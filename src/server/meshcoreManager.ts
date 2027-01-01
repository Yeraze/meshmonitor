/**
 * MeshCore Manager - Core connection and communication layer for MeshCore devices
 *
 * This replaces MeshtasticManager for MeshCore protocol support.
 *
 * MeshCore has two firmware types:
 * - Companion: Full-featured, uses the meshcore.js native JS backend
 * - Repeater: Lightweight, uses text CLI commands over direct serial
 */

import { UNKNOWN_ROOM_AUTHOR } from '../utils/meshcoreKeyMatch.js';
import { advertHasPosition } from '../utils/meshcoreAdvertPosition.js';
import { EventEmitter } from 'events';
import { logger } from '../utils/logger.js';
import { redactCliCommand, extractCliSecret, isSecretReadCommand } from './utils/meshcoreCliRedact.js';
import { isRepeaterReplyTerminator, parseCliReply, getRepeaterGates, type RepeaterGates } from '../utils/meshcoreRepeaterSettings.js';
import { meshcoreLoginRole, type MeshCoreLoginRole } from '../utils/meshcoreLoginRole.js';
import { meshcoreTraceIngestService, type TraceIngestOptions } from './services/meshcoreTraceIngestService.js';
import { decodeTracePacket, traceDataEventFromPacket, formatMeshCoreTraceRoute, formatMeshCorePathDiscovery, type TraceDataEvent } from '../utils/meshcoreTrace.js';
import {
  clampIntervalSetting,
  MESHCORE_AUTO_ANNOUNCE_HOURS,
} from './utils/schedulerInterval.js';
import { isBogusPosition } from '../utils/nullIsland.js';
import { isCorruptMeshCoreContactRecord, sanitizeMeshCoreName } from '../utils/meshcoreName.js';
import databaseService from '../services/database.js';
import { observeNeighbours, type FreshNeighbour } from './services/neighborWatch.js';
import { NEIGHBOR_SNR_RETENTION_HOURS } from '../utils/meshcoreNeighborSnr.js';
import type { NeighborSnrReading } from '../db/repositories/meshcoreNeighborSnr.js';
import { schedulePathHashCollisionCheck } from './services/meshcorePathHashCollisionWatch.js';
import { detectClockOffset } from './services/meshcoreDeviceHealth.js';
import type { MessageEventType, MessageEventProvenance } from '../db/repositories/messageEvents.js';
import { dataEventEmitter } from './services/dataEventEmitter.js';
import { meshCoreTriggerChanges } from './utils/nodeDiscovery.js';
import { compileAutoAckRegex } from './utils/autoAckRegex.js';
import {
  encodeMcoChannelDatagram,
  isChannelDatagramSend,
  MCO_ADVANCED_DATA_TYPE,
} from '../utils/mcoImage/channelDatagram.js';
import { isMcoImageCandidate } from '../utils/mcoImage/detect.js';
import { meshcoreChannelDataAvailable } from '../utils/mcoImage/imageBudget.js';
import { meshcoreChannelMaxBytes } from '../utils/meshcoreMessageLimits.js';
import { compileResponderTriggerRe2, matchCompiledResponderTrigger } from './utils/autoResponderMatcher.js';
import { resolveResponderSyntax, substituteResponderParams, type CompiledResponderTrigger, type ResponderSyntax } from '../utils/responderTrigger.js';
import { resolveAutoAckPreSendDelaySeconds, clampPreSendDelaySeconds } from './autoAckDelay.js';
import { scheduleCron, validateCron, type CronJob } from './utils/cronScheduler.js';
import { getScheduleTimezone } from './utils/scheduleTimezone.js';
import { CronOrIntervalScheduler, type ScheduleMode } from './services/cronOrIntervalScheduler.js';
import { announceFirstTickAfterSaveMs, type AnnounceStartReason } from './services/autoAnnounceService.js';
import { replaceMeshCoreAnnounceTokens } from './utils/meshcoreAnnounceTokens.js';
import { runScript, type RunScriptResult } from './utils/scriptRunner.js';
import { scrubScriptSecrets } from './utils/scriptSecretsSnapshot.js';
import { MeshCoreNativeBackend, MESHCORE_LOGIN_REJECTED, MIN_RAW_PACKET_FW_VER, decodeOutPathLen, type BridgeShapedEvent } from './meshcoreNativeBackend.js';
import {
  MESHCORE_CONTACT_NOT_ON_DEVICE,
  MESHCORE_DEVICE_TABLE_FULL,
  MeshCoreContactNotOnDeviceError,
} from './meshcoreDeviceContactErrors.js';
import { resolveMessageScope, scopeTransportKey } from './meshcoreScopeResolve.js';
import { buildRawGroupTextFrame, RawFrameTooLargeError } from './utils/meshcoreRawGroupText.js';
import { MeshCoreSenderNameError, isMeshCoreSenderNameError } from './errors/meshcoreSenderNameError.js';
import { readSenderNamePolicy, checkSenderName } from './utils/meshcoreSenderNamePolicy.js';
import { decideSenderName, automatedSenderNameMaxBytes } from './utils/meshcoreSenderNameRequest.js';
import type { DbMeshCoreMessage } from '../db/repositories/meshcore.js';
import { isReactionText, isReactionEmoji, mc1ChannelBody } from '../utils/meshcoreReactions.js';
import { readRequiredRepeaters, requiredRepeatersHeard } from '../utils/meshcoreHeardBy.js';
import {
  foldReactionEmoji,
  meshcoreWireSecond,
  mc1HashForChannelWire,
  mc1HashForDm,
  mc1HashForOwnChannelText,
} from '../utils/meshcoreReactionTarget.js';
import {
  emitReactionResolutions,
  invalidatePendingReactions,
  isReactionsInboundEnabled,
  notePendingReaction,
  resolveInboundReaction,
  resolvePendingReactionsFor,
  type MeshCoreReactionFields,
} from './services/meshcoreReactionIngest.js';
import {
  UNKNOWN_SLOT,
  ChannelReorderPlanError,
  buildReorderTarget,
  moveMap,
  planReorderWrites,
  sameSlotValue,
  toSlotValue,
  verifyPlan,
  type BelievedSlotValue,
  type ChannelMove,
  type SlotValue,
} from './meshcoreChannelReorder.js';
import { remapMeshCoreChannelReferences, type ChannelRemapSummary } from './services/meshcoreChannelRemapService.js';
import { TxDisabledError } from './errors/txDisabledError.js';
import { MeshCoreReactionError } from './errors/meshcoreReactionError.js';
import { MeshCoreDeviceCommandError, isMeshCoreDeviceCommandError } from './errors/meshcoreDeviceCommandError.js';
import { derivePublicKeyFromPrivateHex } from './utils/meshcoreKeyDerive.js';
import {
  isReactionsOutboundEnabled,
  planOutboundReaction,
  type OutboundReactionMeta,
} from './services/meshcoreReactionSend.js';
import { MESHCORE_SPLIT_PART_GAP_MS } from './constants/meshcoreMessageLimits.js';
import {
  MESHCORE_TIMER_MAX_CHANNELS,
  MESHCORE_TIMER_CHANNEL_GAP_MS,
  SPLIT_TIMER_MIN_INTERVAL_MINUTES,
} from '../utils/messageSplitLimits.js';
import { timerMinGapMinutes } from './utils/timerSplitGuard.js';
import { planMeshCoreTextParts } from './utils/meshcoreSplitPlan.js';
import { SplitSequenceLock, sendAutomatedTextParts, type AutomatedTextResult } from './utils/automatedTextSplit.js';
import { MeshCoreResendError } from './errors/meshcoreResendError.js';
import {
  MESHCORE_LOGIN_BRIDGE_TIMEOUT_MS,
  MESHCORE_LOGIN_CANCELLED,
  MESHCORE_LOGIN_MAX_ATTEMPTS,
  MESHCORE_LOGIN_RETRY_PAUSE_MS,
} from './constants/meshcoreLogin.js';
import { isRfBridgeCommand, isTransmittingLocalCliVerb, MESHCORE_RECEIVE_ONLY_MESSAGE } from './constants/meshcoreTx.js';
import {
  companionHasNativeCli,
  COMPANION_NATIVE_CLI_MAX_BYTES,
  COMPANION_SYNTHETIC_CLI_VERBS,
} from '../utils/meshcoreCompanionCli.js';
import { meshcorePathDiscoveryTimeoutMs } from './constants/meshcorePathDiscovery.js';
import { MESHCORE_TRACE_BRIDGE_TIMEOUT_MS } from './constants/meshcoreFirmwareTimeout.js';
import type { MeshCoreTraceRunOrigin } from '../db/repositories/meshcoreTraceRuns.js';

/** Sources whose stale `pending` trace attempts were swept in this process. */
const sweptTraceRunSources = new Set<string>();
const PROCESS_START_MS = Date.now();
import {
  parseMeshCoreIgnoreList,
  isMeshCoreIgnoreListEmpty,
  isMeshCoreSenderIgnored,
} from './meshcoreAutoAckIgnore.js';
import {
  MeshCoreVirtualNodeServer,
  type MeshCoreVirtualNodeConfig,
  type OtaPacketEvent,
} from './meshcoreVirtualNodeServer.js';
import {
  MeshCoreObserverPublisher,
  type MeshCoreObserverStatus,
} from './services/meshcoreObserverPublisher.js';
// Type-only import — meshcoreConfig.ts imports MeshCoreConfig (below) from this
// file at runtime, so this side of the edge must stay `import type` to avoid a
// circular runtime dependency. Same pattern already used for
// MeshCoreVirtualNodeConfig above (that cycle runs the other direction).
// reconfigureObserver() (#4457 Phase 2, WP6) needs the `observerConfigFromSource`
// *function* from that same module for normalization parity with the boot path;
// a static value import of it here would make the cycle real (meshcoreConfig.ts
// already imports the MeshCoreManager class by value), so it is resolved with a
// dynamic import() at call time instead — see reconfigureObserver() below.
import type { MeshCoreObserverConfig, MeshCoreSourceConfig, NormalizedObserverConfig } from './meshcoreConfig.js';
import meshcorePacketLogService from './services/meshcorePacketLogService.js';
import { notificationService } from './services/notificationService.js';
import { NewNodeAlertTracker } from './services/newNodeAlertTracker.js';
import { alertMeshCoreNewNode, maybeAlertGatedMeshCoreNewNode } from './services/meshcoreNewNodeAlert.js';
import { serverEventNotificationService } from './services/serverEventNotificationService.js';
import { meshcoreOwnIdentityTracker } from './services/meshcoreOwnIdentityTracker.js';
import {
  isLocalMeshCoreSenderName,
  isRecentSenderNameOverride,
  noteSenderNameOverride,
} from './services/meshcoreLocalSenderNames.js';
export { __resetSenderNameOverridesForTests } from './services/meshcoreLocalSenderNames.js';
import { meshcoreMessageFilter, type MeshCoreClassifyResult } from './services/meshcoreMessageFilter.js';
import { DistanceDeleteScheduler, type DistanceDeleteStartReason } from './services/distanceDeleteScheduler.js';
import { MeshCoreAutoFavoriteScheduler, runAutoFavoriteSweep as runAutoFavoriteSweepService } from './services/meshcoreAutoFavorite.js';
import { claimAutoFloodSlot, autoFloodBudgetRemaining, recentAutoFloods, readAutoFloodBudget } from './services/meshcoreAutoFloodBudget.js';
import { hasKnownOutPath, type AutoFloodKind } from '../utils/meshcoreAutoFloodBudget.js';
import { resolveAutoWelcome, recordWelcomeSend, readAutoWelcomeSettings, withAutoWelcomeLock, claimWelcomeAdvertSlotUnlocked, welcomeChannelLabel, type AutoWelcomeContact, type AutoWelcomeSettings, type WelcomeDecision } from './services/meshcoreAutoWelcome.js';
import { HeartbeatScheduler } from './services/heartbeatScheduler.js';
import type { DbMeshCorePacket, DbMeshCoreNode, MeshCoreKeyAccessFilter } from '../db/repositories/meshcore.js';
import type { ISourceManager, SourceStatus } from './sourceManagerRegistry.js';
import { decodeMeshCorePacket } from '../utils/meshcorePacketDecode.js';
import { MESHCORE_SECRET_BYTES } from '../utils/meshcoreHelpers.js';
import { MESHCORE_PAYLOAD_ADVERT, computeMeshCoreHopsAway } from '../utils/coverage.js';
import {
  ingestAdvertFrame,
  decryptGroupTextFrame,
  frameChannelMessageId,
  frameRoomPostId,
  anySecretMatchesChannelHash,
  channelKeyFingerprint,
  keyedChannelIndex,
  pskToHex,
  MESHCORE_OLD_SLOT_BASE,
  MESHCORE_UNRESOLVED_KEY_FINGERPRINT,
  type DecryptedGroupText,
  type IngestedAdvert,
} from './services/meshcoreFrameIngest.js';
import { storeDecryptedChannelText } from './services/meshcoreChannelTextStore.js';
import { maybeRecordMeshCoreCoverageReception } from './utils/coverageMeshCore.js';
import { maybeRecordMeshCoreLink } from './services/crossSourceLinkRecorder.js';
import { maybeRecordMeshCoreDirectRf } from './services/directRfContactRecorder.js';
import { walkaboutService } from './services/walkaboutService.js';
import { recordMeshCorePathLinks, meshcorePathLinkRecorder } from './services/meshcorePathLinks.js';
import { peekRouteEvidence, pickRouteHops } from './services/meshcoreRouteEvidence.js';
import { buildMeshCoreFlight, emitPacketFlight } from './services/packetFlights.js';
import { parsePathHops, pathHashBytesOf, formatRoute, formatRouteNames, buildTracePathHops, rewidthPathHops, hopByteForKey } from '../utils/meshcorePath.js';
import { parseRepeaterNameResponse } from '../utils/meshcoreRepeaterName.js';
import {
  MESHCORE_PUBLIC_CHANNEL_SECRET,
  channelEchoKey,
  groupDataPlaintextLength,
  groupTextPlaintextLength,
  isChannelEchoObservable,
  tryDecodeGroupDataPayload,
  tryDecodeGroupTextPayload,
  encodeGroupDataPayload,
  encodeGroupTextPayload,
} from './utils/meshcoreGroupEcho.js';
import { getMeshCoreSourcePkiKeyStore } from './services/meshcoreSourcePkiKeyStore.js';
import { deriveMeshCoreDmSecret, tryDecodeDmTextPayload } from './utils/meshcoreDmCrypto.js';
import { safeJson } from './utils/redactSecrets.js';
import {
  classifyRepeaterSerialLine,
  isRepeaterStreamingLine,
  RepeaterPacketLinePairer,
  parseRepeaterPublicKeyReply,
  isNeighborsReplyPossiblyTruncated,
  nextRepeaterNeighborsPollDelay,
  resolveNeighbourPrefix,
  REPEATER_NEIGHBORS_POLL_INTERVAL_MS,
  REPEATER_NEIGHBORS_IDLE_GAP_MS,
  type RepeaterRawPacket,
} from './utils/meshcoreRepeaterSerial.js';
import {
  mapStatsCore,
  mapStatsRadio,
  mapStatsPackets,
  parseRepeaterStatsCore,
  parseRepeaterStatsRadio,
  parseRepeaterStatsPackets,
  parseRepeaterClockReply,
  parseRepeaterVerReply,
  parseRepeaterBoardReply,
  REPEATER_STATS_IDLE_GAP_MS,
  REPEATER_STATS_TIMEOUT_MS,
  REPEATER_CLOCK_RESOLUTION_SECS,
} from './utils/meshcoreRepeaterStats.js';
import { parseMeshcoreNeighborsResponse } from './utils/parseMeshcoreNeighbors.js';
import {
  ManualMeshTxQueue,
  type ManualMeshTxRequest,
  type ManualMeshTxResult,
  type ManualMeshTxStatus,
} from './services/meshcoreManualTxQueue.js';
import { parseObserverFrame, meshCorePacketHashOrUndefined } from './services/meshcoreObserverPacket.js';
import { meshcoreCoreScopeService, meshCorePayloadHash } from './services/meshcoreCoreScopeService.js';
import { parseMeshCoreObserverReport, type MeshCoreObserverReport } from '../utils/meshcoreObserverReport.js';
import { getPayloadTypeName, getRouteTypeName } from '@michaelhart/meshcore-decoder';
import {
  fetchNeighbourPages,
  mergeNeighbourRows,
  MESH_TX_FLOOR_MS,
  MANUAL_NEIGHBOURS_MAX_PAGES,
  AUTOMATED_NEIGHBOURS_MAX_PAGES,
  NEIGHBOURS_ORDER_NEWEST,
  NEIGHBOURS_ORDER_STRONGEST,
  type RawNeighbour,
} from './services/meshcoreNeighboursPaging.js';
import type {
  NeighboursFetchEvent,
  NeighboursFetchSummary,
  NeighboursStoreAction,
  ResolvedNeighbour,
} from './services/meshcoreNeighboursFetchProgress.js';
import {
  type MeshCoreAdvertMode,
  isMeshCoreAdvertMode,
  resolveMeshCoreAdvertMode,
  LEGACY_MESHCORE_ADVERT_MODE,
  MESHCORE_AUTOMATED_FLOOD_ADVERT_MIN_INTERVAL_MS,
} from '../types/meshcoreAdvert.js';
import { MeshCoreZeroHopAdvertUnsupportedError, classifyRepeaterAdvertReply } from './utils/meshcoreAdvert.js';
import { plausibleMeshCoreTimeMs, plausibleMeshCoreMessageTimeMs, plausibleMeshCoreTimeMsOrUndefined } from '../utils/meshcoreTimestamp.js';
import { runForwarding, parseStoredForwardingRules } from './utils/forwardingEngine.js';
import { FORWARDING_SETTING_KEY } from '../types/forwarding.js';
import { isForwardingEnabled } from './services/forwardingStateService.js';
import { isOwnPublicKey, isOwnPublicKeyPrefix } from './utils/ownNodes.js';
import {
  MeshCoreAutoPingController,
  isAutoPingCommandText,
  isAutoPingOutputText,
  type MeshCoreAutoPingSessionInfo,
} from './meshcoreAutoPing.js';

// Dynamic imports for optional serialport dependency
// These are loaded only when MeshCore is enabled to avoid requiring native build tools
let SerialPort: typeof import('serialport').SerialPort | null = null;
let ReadlineParser: typeof import('@serialport/parser-readline').ReadlineParser | null = null;

async function loadSerialPort(): Promise<boolean> {
  if (SerialPort !== null) return true;
  try {
    const serialportModule = await import('serialport');
    const parserModule = await import('@serialport/parser-readline');
    SerialPort = serialportModule.SerialPort;
    ReadlineParser = parserModule.ReadlineParser;
    logger.info('[MeshCore] Serial port support loaded');
    return true;
  } catch (error) {
    logger.warn('[MeshCore] Serial port not available - install serialport package for serial support');
    return false;
  }
}

// Telemetry mode wire values: 0 = never, 1 = device (only added contacts), 2 = always
function parseTelemetryMode(value: unknown): TelemetryMode | undefined {
  if (value === 0) return 'never';
  if (value === 1) return 'device';
  if (value === 2) return 'always';
  return undefined;
}

/** Direct route types: each relay removes its own hash from the path. */
const MESHCORE_ROUTE_DIRECT = 0x02;
const MESHCORE_ROUTE_TRANSPORT_DIRECT = 0x03;

/** A DM we sent, waiting for a repeater's copy of it (#6194). */
interface PendingDmSend {
  toPublicKey: string;
  sentAt: number;
  senderTimestamp: number;
  text?: string;
  /** The contact's stored path at send time; empty when it had none (#6962). */
  sentPath?: string[];
}

/**
 * The hops of a direct route that have already relayed: those missing from the
 * front of `remaining`. Empty when `remaining` is not the tail of `sentPath`,
 * or when no hop is gone.
 */
function relayedDirectHops(sentPath: string[], remaining: string[]): string[] {
  const gone = sentPath.length - remaining.length;
  if (gone <= 0 || !remaining.every((hash, i) => hash === sentPath[gone + i])) return [];
  return sentPath.slice(0, gone);
}

/**
 * Decode the hop count from the packed MeshCore `pathLen` byte. The wire
 * format packs the hash-size in the top 2 bits and the hop count in the
 * bottom 6 bits. The sentinel value 0xFF means "sent direct" (no flood),
 * which we report as 0 hops. Returns null when no value is available.
 */
function decodePathLenHopCount(pathLen: number | undefined | null): number | null {
  if (pathLen === undefined || pathLen === null) return null;
  if (pathLen === 0xff) return 0;
  return pathLen & 0x3f;
}

/**
 * Render a relay-hash hop list (already-hex strings from LogRxData parsing)
 * into the comma-separated form `replaceAutoAckTokens` expects for
 * {ROUTE}. Returns null when no hops are present.
 */
function formatPathHops(hops: unknown): string | null {
  if (!Array.isArray(hops) || hops.length === 0) return null;
  const filtered = hops.filter((h): h is string => typeof h === 'string' && h.length > 0);
  return filtered.length > 0 ? filtered.join(',') : null;
}

/**
 * Validate-and-extract barrier for a caller-supplied MeshCore public key.
 *
 * Used by code paths that may either target a remote contact (64-char
 * hex pubkey) or fall through to a local CLI variant when no key is
 * supplied. Returning the sanitised value as a NEW variable — rather
 * than just throwing on bad input — gives CodeQL a recognisable
 * sanitiser barrier for the `js/user-controlled-bypass` query: every
 * downstream branch reads `sanitizedKey`, not the original input.
 *
 *  - undefined / null / '' → null  (route to the local variant)
 *  - 64-char hex string    → lowercase normalised form
 *  - anything else         → throws an explanatory Error
 */
function validateMeshCorePubKey(input: string | null | undefined): string | null {
  if (input === undefined || input === null || input === '') return null;
  const normalized = input.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new Error('publicKey must be a 64-char hex string');
  }
  return normalized;
}

/**
 * Decide whether a channel slot reported by the firmware is actually in use.
 * MeshCore Companion firmware doesn't error on unconfigured slots — it
 * returns success with an empty name and a 16-byte all-zero secret. We
 * treat that exact shape as "empty slot" and skip it during DB sync. A slot
 * with EITHER a non-empty name OR a non-zero secret is considered
 * configured (so a user who chose to leave the name blank but generated a
 * real key is preserved).
 */
function isConfiguredMeshCoreChannel(ch: { name: string; secretHex: string }): boolean {
  const nameTrim = (ch.name || '').trim();
  const hasName = nameTrim.length > 0;
  const hasSecret = !!ch.secretHex && /[1-9a-f]/i.test(ch.secretHex);
  return hasName || hasSecret;
}

/**
 * Display name for MeshCore's implicit slot-0 "Public" channel (#4733).
 * Firmware never reports a name/secret for it — it reads as an empty slot
 * (see `isConfiguredMeshCoreChannel`) — so it needs a synthetic DB row to be
 * visible anywhere a channel needs to be picked from a list, e.g. the
 * Automation Engine's "On channel" trigger.
 */
const MESHCORE_PUBLIC_CHANNEL_NAME = 'Public';

// MeshCore device types
export enum MeshCoreDeviceType {
  UNKNOWN = 0,
  COMPANION = 1,
  REPEATER = 2,
  ROOM_SERVER = 3,
}


/**
 * Node-type filter bitmasks for active discovery (CTL_TYPE_NODE_DISCOVER_REQ).
 * The wire `filter` byte is a bitmask of `(1 << ADV_TYPE)` — only nodes whose
 * advert type bit is set will respond. ADV_TYPE values (firmware): Chat=1,
 * Repeater=2, Room=3, Sensor=4. See `reference_meshcore_node_discovery_protocol`.
 */
export const MeshCoreDiscoverFilter = {
  /**
   * All node types (Chat | Repeater | Room | Sensor) — the broad "nearby"
   * sweep, matching the mobile app's "Discover Nearby Nodes". In practice
   * only repeaters/room-servers/sensors answer (their firmware self-responds);
   * companion (Chat) devices do not reply to discovery in current MeshCore
   * firmware, so they won't appear here. The Chat bit is still set so they'd
   * be surfaced if a responder ever exists (see MeshCore issue #1027).
   */
  NEARBY: (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4), // 0x1E
  /** Infrastructure only: repeaters + room servers (ADV_TYPE_REPEATER | ADV_TYPE_ROOM). */
  REPEATERS: (1 << 2) | (1 << 3), // 0x0C
  /** Sensors only (ADV_TYPE_SENSOR) — matches the mobile app's "Discover Sensors". */
  SENSORS: 1 << 4, // 0x10
} as const;

export type MeshCoreDiscoverMode = 'nearby' | 'repeaters' | 'sensors';

/**
 * The raw advert frame behind a node trigger (#5534, #5595): its packet hash
 * and how many relays it crossed. Absent when no frame caused the event (a
 * path update, a discovery reply, a contact re-read).
 */
export interface MeshCoreAdvertOrigin {
  packetHash?: string;
  hops?: number;
}

/**
 * Contact facts carried on trigger.nodeDiscovered / trigger.nodeUpdated
 * (#5595). Exported for unit tests.
 *
 *  - `hops` comes ONLY from the advert frame. The cached route length is a
 *    different number (the route we would SEND on) and goes out as
 *    `routeHops`; one never stands in for the other.
 *  - `lastHeard` is `lastSeen`, which this manager always keeps in epoch
 *    MILLISECONDS on our own clock. `lastAdvert` is the sender's clock in
 *    seconds and is not used.
 */
export function meshCoreNodeTriggerPayload(
  contact: Pick<MeshCoreContact, 'advType' | 'pathLen' | 'lastSeen'>,
  origin: MeshCoreAdvertOrigin | undefined,
): { packetHash?: string; hops?: number; advType?: number; routeHops?: number; lastHeard?: number } {
  const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  return {
    packetHash: origin?.packetHash,
    hops: isCount(origin?.hops) ? origin.hops : undefined,
    advType: typeof contact.advType === 'number' ? contact.advType : undefined,
    routeHops: isCount(contact.pathLen) ? contact.pathLen : undefined,
    lastHeard: typeof contact.lastSeen === 'number' && contact.lastSeen > 0 ? contact.lastSeen : undefined,
  };
}

/**
 * One node that answered a discovery sweep (#4516).
 *
 * The two SNRs are the "there and back" pair: `snr` is what our radio measured
 * on the response, `snrToNode` is what the responder measured on our request.
 * Both come from the same 0x8E frame — the reverse direction was simply never
 * read before. Every field but the key is nullable because a discovery
 * response carries only key + type + signal; the name is filled in afterwards
 * from the contact store, and stays null for a node that has not advertised
 * and does not answer an ANON_REQ OWNER.
 */
export interface MeshCoreDiscoveredNode {
  publicKey: string;
  name: string | null;
  advType: number | null;
  /** SNR our radio measured on the response — how well we hear them. */
  snr: number | null;
  /** SNR the responder measured on our request — how well they hear us. */
  snrToNode: number | null;
  rssi: number | null;
  /** True when this key was not already in the contact store before the sweep. */
  isNew: boolean;
}

/** Result of a share-contact request, carrying an actionable reason on failure. */
/**
 * Outcome of a `set_out_path` write (#4625).
 *
 * `applied` is what callers branch on for success/failure. `ackConfirmed`
 * distinguishes "the device said Ok" from "the Ok was lost in radio chatter but
 * the write almost certainly landed" — the latter must NOT be reported to a
 * user as a failure, because the path IS installed.
 */
export interface SetOutPathResult {
  applied: boolean;
  ackConfirmed: boolean;
}

const SET_OUT_PATH_REJECTED: SetOutPathResult = { applied: false, ackConfirmed: false };

export interface ShareContactResult {
  ok: boolean;
  error?: string;
}

/**
 * Result of {@link MeshCoreManager.pingContactZeroHop} (issue #4393).
 *
 * A zero-hop ping is a TRACE (companion command `SendTracePath`, opcode 36)
 * whose path is the single 1-byte hash of the target's public key. Only a node
 * in DIRECT radio range that forwards packets can answer it, so a reply proves
 * direct reachability and a timeout means "not directly reachable".
 *
 * `snrToTarget` is the SNR the *target* measured on our outbound frame;
 * `snrFromTarget` is the SNR our own radio measured on the returning frame.
 * `rttMs` is measured host-side around the companion command, so it includes
 * the USB/TCP link latency as well as airtime — treat it as approximate.
 */
/** A finished trace: per-hop SNRs plus the hops actually traced. */
export interface MeshCoreTracePathResult {
  hops: { index: number; snr: number }[];
  lastSnr: number;
  /** Hop hashes actually traced, one per entry in `hops` (#5485). */
  path: string[];
}

/**
 * Outcome of {@link MeshCoreManager.traceContactPathDetailed} (#5588).
 * `timeout` means the trace went out and no reply came inside the wait;
 * `failed` covers every other case (no path, disconnected, device error).
 * Neither is retried.
 */
export type MeshCoreTracePathOutcome =
  | ({ ok: true } & MeshCoreTracePathResult)
  | {
      ok: false;
      reason: 'timeout';
      /** How long the backend waited for the reply, in ms. */
      waitMs: number;
      /** Firmware `suggested_timeout_ms` from the Sent ack (0 = none seen). */
      suggestedTimeoutMs: number;
    }
  | { ok: false; reason: 'failed' };

export type ZeroHopPingResult =
  | {
      ok: true;
      /** Path hash byte used (first byte of the target public key), hex. */
      hopHash: string;
      rttMs: number;
      snrToTarget: number | null;
      snrFromTarget: number;
    }
  | {
      ok: false;
      reason: 'not-companion' | 'disconnected' | 'unknown-contact' | 'no-reply';
      error: string;
    };

/**
 * Result of {@link MeshCoreManager.syncDeviceTime}. `reason` distinguishes the
 * pre-flight guard failures (which the route reports as a 409) from an actual
 * device/command failure (`command-failed`, reported as a 502 with `error`).
 */
export type SyncDeviceTimeResult =
  | { ok: true }
  | { ok: false; reason: 'not-companion' | 'disconnected' | 'command-failed' | 'clock-ahead'; error?: string };

// Connection types
export enum ConnectionType {
  SERIAL = 'serial',
  TCP = 'tcp',
}

/**
 * Operator-defined auto-responder trigger, persisted per source as a
 * JSON array at the `meshcoreAutoResponderTriggers` setting key. Fires
 * from the manager's incoming-message handler — one regex per row, one
 * text response per match. Intentionally narrower than the Meshtastic
 * AutoResponder (no HTTP/script/traceroute response types) so v1 can
 * land without dragging the script-runner sandbox into the MeshCore
 * surface.
 */
/** Scope/region selection shared by every MeshCore automation that sends a
 *  message (auto-responder, auto-ack, auto-announce, timer triggers) — #3833. */
export type MeshCoreAutomationScopeMode = 'inherit' | 'trigger' | 'unscoped' | 'named';
export interface MeshCoreAutomationScopeConfig {
  /**
   * Region a sent message floods to (the only per-message propagation lever in
   * MeshCore — repeaters only forward a scoped flood for regions they carry).
   * `inherit` (default) = channel scope → source default; `trigger` = the
   * triggering message's own scope; `unscoped` = flood with no region;
   * `named` = the region in `scopeName`.
   */
  scopeMode?: MeshCoreAutomationScopeMode;
  /** Region name when `scopeMode === 'named'`. */
  scopeName?: string;
}

export interface MeshCoreAutoResponderTrigger extends MeshCoreAutomationScopeConfig {
  /** Channel replies only: send under this sender name when the source allows it (#6341 P4). */
  senderName?: string;
  /** Split a long reply into up to 3 marked parts instead of truncating (#6316). */
  multiline?: boolean;
  id: string;
  name: string;
  enabled: boolean;
  /**
   * Trigger text, read in `syntax`: a case-insensitive unanchored regex, or
   * the Meshtastic placeholder DSL.
   */
  pattern: string;
  /**
   * `'regex'` (bare, unanchored, case-insensitive) or `'pattern'` (the
   * placeholder DSL with `{name}` captures). Missing = `'regex'`, the
   * behaviour every trigger saved before #5924 had.
   */
  syntax?: ResponderSyntax;
  /**
   * Action to take on match. `text` sends `response` rendered against
   * announce tokens; `script` runs `scriptPath` and sends each entry of
   * the script's `wouldSendMessages` output.
   */
  responseType?: 'text' | 'script';
  /** Response template (only consulted for responseType === 'text'). */
  response: string;
  /** Script filename inside /data/scripts (responseType === 'script'). */
  scriptPath?: string;
  /** Whitespace-separated argv passed to the script. Token-expanded. */
  scriptArgs?: string;
  /** Channel indexes the trigger should listen on. Omit/empty = none. */
  channels: number[];
  /** Listen on DMs in addition to channels. */
  listenDMs: boolean;
  /** Always answer as a DM, even when the trigger came from a channel. */
  replyAsDM: boolean;
  /** Per-sender cooldown in seconds. 0 disables. */
  cooldownSeconds: number;
  /**
   * Delay (seconds) to wait after a match before sending the reply, so a
   * relaying repeater can finish its own TX first (#3953, mirrors
   * Auto-Acknowledge's pre-send delay). 0/absent = send immediately; clamped
   * to 0–120. Applies once per fire, to both text and script responses.
   */
  preSendDelaySeconds?: number;
}

/**
 * Operator-defined timer trigger persisted (per source) as a JSON array
 * at the `meshcoreTimerTriggers` setting key. One scheduler entry per
 * row; the runner reads the row by id at fire time so a freshly-saved
 * template applies on the next tick.
 */
export interface MeshCoreTimerTrigger extends MeshCoreAutomationScopeConfig {
  /** Channel sends only: send under this sender name when the source allows it (#6341 P4). */
  senderName?: string;
  /** Split a long message into up to 3 marked parts (#6316). Needs interval >= 5 min. */
  multiline?: boolean;
  id: string;
  name: string;
  enabled: boolean;
  /** `cron` uses cronExpression; `interval` uses intervalMinutes. */
  scheduleType: 'cron' | 'interval';
  cronExpression?: string;
  intervalMinutes?: number;
  /**
   * `text` sends `response` rendered against announce tokens;
   * `advert` ignores `response`;
   * `script` runs `scriptPath` and routes wouldSendMessages to
   * `destination` (channel or dm).
   */
  responseType: 'text' | 'advert' | 'script';
  response?: string;
  /**
   * Advert reach when `responseType === 'advert'`. Absent on triggers saved
   * before the field existed — those keep flooding (LEGACY_MESHCORE_ADVERT_MODE)
   * and fall under the automated flood floor. New triggers default to zero_hop.
   */
  advertMode?: MeshCoreAdvertMode;
  /** Script filename inside /data/scripts (responseType === 'script'). */
  scriptPath?: string;
  /** Whitespace-separated argv passed to the script. Token-expanded. */
  scriptArgs?: string;
  /** Where to send a `text` / `script` response. `channel` requires at least one channel; `dm` requires `contactPublicKey`. */
  destination?: 'channel' | 'dm';
  /** Channel indexes to send to when `destination === 'channel'` (#6230). */
  channelIndexes?: number[];
  /** @deprecated Use channelIndexes. Kept so old single-channel timers keep working (#6230). */
  channelIndex?: number;
  contactPublicKey?: string;
  // Last-run telemetry. Written by `runTimerTrigger` so the UI can show
  // "ran 5m ago" without re-querying the device.
  lastRun?: number;
  lastResult?: 'success' | 'error';
  lastError?: string;
}

export interface MeshCoreConfig {
  connectionType: ConnectionType;
  serialPort?: string;
  tcpHost?: string;
  tcpPort?: number;
  baudRate?: number;
  firmwareType?: 'companion' | 'repeater';

  // Heartbeat / auto-reconnect (default off). Companion: probes the native
  // backend. Repeater (#5563): probes the serial CLI with `clock`.
  // See docs/internal/meshcore-design/meshcore-heartbeat-proposal.md.
  heartbeatIntervalSeconds?: number;   // 0 = disabled. v1 native default: 0.
  heartbeatTimeoutMs?: number;         // default 5000.
  heartbeatMaxFailures?: number;       // default 3.
  reconnectInitialDelayMs?: number;    // default 1000.
  reconnectMaxDelayMs?: number;        // default 60000.
  reconnectMaxAttempts?: number;       // default 0 (forever).

  // Virtual Node server (opt-in). Exposes this MeshCore node over TCP so the
  // MeshCore mobile app can connect through MeshMonitor over WiFi (issue #3535).
  // See docs/internal/dev-notes/MESHCORE_VIRTUAL_NODE_DESIGN.md.
  virtualNode?: MeshCoreVirtualNodeConfig;

  /**
   * Analyzer Observer MQTT output (#4457), normalized and multi-broker-aware
   * (#5014 Phase 1 WP3). Consumed by the publisher. This is a NARROWING of
   * the field's pre-#5014 type (`MeshCoreObserverConfig`) — the manager only
   * ever assigns it from `observerConfigFromSource`, which now returns the
   * richer `NormalizedObserverConfig` shape.
   */
  observer?: NormalizedObserverConfig;
}

/**
 * MeshCoreManager.getStatus() return type. Extends the base SourceStatus with
 * an optional `observer` sub-object (#4457 Phase 2 WP5) — present only when an
 * Analyzer Observer publisher is constructed for this source. Conditionally
 * spread in getStatus() so the JSON is byte-identical for every source
 * without an observer (no new key appears for existing consumers).
 */
export interface MeshCoreSourceStatus extends SourceStatus {
  observer?: MeshCoreObserverStatus;
}

export type MeshCoreConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed';

export interface MeshCoreHeartbeatStatus {
  state: MeshCoreConnectionState;
  consecutiveFailures: number;
  lastSuccessfulProbeAt: number | null;
  nextReconnectAt: number | null;
  reconnectAttempts: number;
}

export type TelemetryMode = 'always' | 'device' | 'never';

export interface MeshCoreNode {
  publicKey: string;
  name: string;
  advType: MeshCoreDeviceType;
  txPower?: number;
  maxTxPower?: number;
  radioFreq?: number;
  radioBw?: number;
  radioSf?: number;
  radioCr?: number;
  lastHeard?: number;
  /** #5390: earliest reception on this source, epoch MILLISECONDS (like lastHeard). */
  firstHeard?: number;
  /** #5553: when the LOCAL repeater's `neighbors` table last listed this node
   *  (ms). Unset = known from a RAW advert only, not a zero-hop neighbour. */
  repeaterNeighborAt?: number;
  /** #6220: hop count from `meshcore_nodes.path_len` (0 = direct). Unset =
   *  unknown, e.g. a companion contact on OUT_PATH_UNKNOWN. */
  pathLen?: number;
  rssi?: number;
  snr?: number;
  batteryMv?: number;
  uptimeSecs?: number;
  latitude?: number;
  longitude?: number;
  /** #5578: 'telemetry' when the stored fix is a live GNSS reading, else
   *  'contact' (advert position) or unset. From `meshcore_nodes`. */
  positionSource?: 'contact' | 'telemetry' | null;
  /** #5578: did the latest advert heard carry a position? `false` = no (the
   *  coordinates above are then the last known fix); unset/null = unknown. */
  lastAdvertHadPosition?: boolean | null;
  /** P7a #6254: latest checked advert signature; null/unset = not checked. */
  advertSignatureVerified?: boolean | null;
  /**
   * #6281: persisted clock offset (seconds; receipt minus the node's own time,
   * positive = node behind). Set only while the security scan flags the node.
   */
  clockOffsetSeconds?: number | null;
  advLocPolicy?: number;
  /** Add contacts only on explicit request (1) vs automatically (0). From SelfInfo. */
  manualAddContacts?: number;
  /** Extra direct ACKs per received ACK-wanting DM (companion-v1.7.4+). From SelfInfo; unset on older firmware. */
  multiAcks?: number;
  /**
   * Server-side favorite flag (migration 094). Stored locally only — never
   * pushed to the device. Favorited nodes pin to the top of the node list.
   */
  isFavorite?: boolean;
  telemetryModeBase?: TelemetryMode;
  telemetryModeLoc?: TelemetryMode;
  telemetryModeEnv?: TelemetryMode;
  /** From DeviceQuery — populated by the telemetry poller. In-memory only;
   *  re-derived from the device on each poll cycle (no DB persistence). */
  firmwareVer?: number;
  firmwareBuild?: string;
  model?: string;
  ver?: string;
  /** Contact and channel capacity, also from DeviceQuery. The Virtual Node reports them (#5916). */
  maxContacts?: number;
  maxChannels?: number;
}

/**
 * Analyzer Observer (#4457 Phase 2) `radio` status field: `freq,bw,sf,cr` when
 * every one of the four is a known number, else undefined. Module-local (not
 * exported) — only startObserver() needs it.
 */
function formatRadioInfo(node: MeshCoreNode | null): string | undefined {
  if (
    typeof node?.radioFreq !== 'number' ||
    typeof node?.radioBw !== 'number' ||
    typeof node?.radioSf !== 'number' ||
    typeof node?.radioCr !== 'number'
  ) {
    return undefined;
  }
  return `${node.radioFreq},${node.radioBw},${node.radioSf},${node.radioCr}`;
}

/** Result of a sent Discover Path request (#5508). */
export interface MeshCoreDiscoverPathResult {
  /** Firmware `suggested_timeout_ms` from the Sent ack (0 = none given). */
  suggestedTimeoutMs: number;
  /** How long the UI should wait for the reply (20–60 s). */
  discoveryTimeoutMs: number;
}

export interface MeshCoreContact {
  publicKey: string;
  advName?: string;
  name?: string;
  lastSeen?: number;
  rssi?: number;
  snr?: number;
  advType?: MeshCoreDeviceType;
  latitude?: number;
  longitude?: number;
  /**
   * #5578: did the latest advert we heard from this contact carry a position?
   * Set only from evidence about that advert (the raw advert frame, a full
   * NewAdvert payload, or a device contact record with no coordinates).
   * Undefined = unknown; `persistContact` then leaves the stored value alone.
   * `latitude`/`longitude` above keep the last known fix either way.
   */
  lastAdvertHadPosition?: boolean;
  lastAdvert?: number;
  /**
   * Hop count of the cached forwarding route to this contact. `null` /
   * undefined means the firmware's OUT_PATH_UNKNOWN sentinel is set —
   * the next send will be flooded.
   */
  pathLen?: number | null;
  /**
   * Comma-separated hex chain of hop hashes for the cached forwarding
   * route (e.g. "a3,7f,02"). `null` / undefined means OUT_PATH_UNKNOWN.
   */
  outPath?: string | null;
  /**
   * In-memory only (#5508): epoch ms when the last PATH_DISCOVERY_RESPONSE
   * (0x8D) for this contact arrived. Lets the Discover Path button count a
   * reply even when the returned path matches the cached one. Not persisted,
   * and a device contact refresh may drop it.
   */
  pathDiscoveredAt?: number;
  /**
   * Raw firmware `ContactInfo.flags` byte as last read from the device
   * (bit 0 = favourite, bits 1..7 = telemetry-permission bits). Undefined for
   * DB-seeded contacts we haven't yet read live.
   */
  flags?: number;
  /**
   * Whether the firmware's favourite bit (flags & 0x01) is currently set on the
   * device for this contact. This is what actually protects the contact from
   * contact-table eviction (#4838), separate from MeshMonitor's local
   * `meshcore_nodes.isFavorite` column. `reconcileDeviceFavorites` keeps the two
   * in sync.
   */
  deviceFavorite?: boolean;
  /**
   * Whether this contact is in the companion's saved contact table (#5349).
   * The firmware resolves login / status / DM targets from that table only.
   *  - `true`: read from `get_contacts`, or a 0x80 Advert push (the firmware
   *    sends 0x80 only for contacts it stored).
   *  - `false`: a 0x8A NewAdvert push (the firmware sends 0x8A only for a
   *    contact it did NOT store — manual-add mode, hop limit, or table full),
   *    or a 0x8F CONTACT_DELETED eviction.
   *  - `undefined`: unknown (e.g. seeded from the DB).
   */
  onDevice?: boolean;
}

/**
 * Build the contact record the client views read from a durable
 * `meshcore_nodes` row. The one mapping for both users: seeding a companion's
 * in-memory contact map, and the contact list of a source that keeps none
 * (a Repeater, #5632). `onDevice` stays unset: a row says nothing about a
 * radio's contact table.
 */
export function contactFromNodeRow(n: DbMeshCoreNode): MeshCoreContact {
  return {
    publicKey: n.publicKey,
    advName: n.name ?? undefined,
    name: n.name ?? undefined,
    advType: (n.advType ?? undefined) as MeshCoreDeviceType | undefined,
    rssi: n.rssi ?? undefined,
    snr: n.snr ?? undefined,
    latitude: n.latitude ?? undefined,
    longitude: n.longitude ?? undefined,
    // #5578: keep the stored latest-advert flag with the contact.
    lastAdvertHadPosition: n.lastAdvertHadPosition ?? undefined,
    // Drop a drifted value stored before #5339 rather than pass it on.
    lastSeen: plausibleMeshCoreTimeMsOrUndefined(n.lastHeard),
    outPath: n.outPath ?? null,
    pathLen: n.pathLen ?? null,
  };
}

/** Why an automatic flood was not sent (#6748). */
export type AutoFloodSkipReason = 'budget';
/** Cap on the in-memory skip log behind the last-24 h counters. */
const AUTO_FLOOD_SKIP_LOG_CAP = 5000;

/** Last-24 h automatic-flood counters for the flood-budget settings (#6748). */
export interface AutoFloodStats {
  budget: number;
  /** Automatic floods sent in the trailing 24 h, by kind. */
  sent: { total: number; neighbours: number; telemetry: number };
  /** Skipped in the trailing 24 h (since the last restart) because the budget was spent. */
  skipped: { budget: number };
}

/**
 * Result of a MeshCore send. `ok` mirrors the legacy boolean return of
 * `sendMessage`; for a DM the firmware also assigns an `expectedAckCrc` (the
 * value a later SendConfirmed push will carry) and an `estTimeout` hint, both
 * surfaced via {@link MeshCoreManager.sendMessageWithResult} for the Virtual
 * Node ack bridge (#3869). Channel sends are unacked, so these are undefined.
 */
export interface MeshCoreSendResult {
  ok: boolean;
  expectedAckCrc?: number;
  estTimeout?: number;
  /** The wire `senderTimestamp` (epoch seconds) this send was stamped with
   *  (#5202). Callers that may need to retry this exact send (DM ack-timeout,
   *  channel echo-miss) must reuse this value rather than letting a resend
   *  mint a fresh one — see {@link MeshCoreManager.performScopedSend}. */
  senderTimestamp?: number;
  /** The row this send stored (and emitted), when it stored one. Not set on a
   *  failed send or an auto-retry resend (#5762). */
  message?: MeshCoreMessage;
}

/** MeshCore PAYLOAD_TYPE_GRP_TXT — a channel text message. */
const MESHCORE_PAYLOAD_GRP_TXT = 0x05;

/** One own channel send awaiting its heard-by echo (#3700). */
export interface PendingChannelSend {
  channelIdx: number;
  sentAt: number;
  text: string;
  /** Raw override sends (#6282): the exact payload we sent, compared directly. */
  payloadHex?: string;
  /** Raw override sends (#6282): the name in the packet (default: node name). */
  senderName?: string;
  /** Picture sent as group data (#6698): the datagram bytes we sent, hex. Its
   *  echo is a GRP_DATA packet whose decrypted data must equal these bytes. */
  datagramHex?: string;
}

/** How long a raw send's own radio copy is suppressed (#6282). */
const OWN_RAW_ECHO_TTL_MS = 10 * 60 * 1000;
/** How often a neighbour read also drops expired SNR history (#6948). */
const NEIGHBOUR_SNR_PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;

/** Shared inputs of the received-message tail (#5759). */
interface ReceivedMessageOpts {
  isDM: boolean;
  channelIdx?: number;
  hopCount: number | null;
  route: string | null;
  verdict: MeshCoreClassifyResult;
  mc1Hash: string | null;
  logLine: string;
  /** False for the legacy serial `MSG:` path: no auto-ack / responder / forwarding. */
  autoReplies?: boolean;
}

export interface MeshCoreMessage extends MeshCoreReactionFields {
  id: string;
  fromPublicKey: string;
  /** Sender display name. For channel messages, parsed from the "Name: " prefix
   *  MeshCore devices add to the body (channel packets carry no per-sender identity
   *  on the wire). For DMs and room posts, taken from the resolved contact. */
  fromName?: string;
  toPublicKey?: string; // null for broadcast
  text: string;
  timestamp: number;
  /**
   * Ignore / Block (#5408): set on the live socket copy of an ignored message,
   * and by read routes from the CURRENT lists. Never persisted.
   */
  filtered?: 'ignore' | 'block';
  /**
   * MeshMonitor's own wall clock (ms) when this message was created or observed
   * — NOT the sender's clock, and stamped identically for both directions.
   *
   * `timestamp` cannot order a stream: a received message takes its time from
   * the wire's `sender_timestamp`, which MeshCore carries in whole SECONDS,
   * while a locally-sent message gets `Date.now()` to the millisecond. A remote
   * auto-responder replying inside the same second therefore sorted BEFORE its
   * own trigger (observed: trigger …213050, reply …213000 despite arriving
   * 1.4 s later). Ordering compares `timestamp` per-second and breaks ties on
   * this field — see src/components/MeshCore/messageOrder.ts.
   */
  receivedAt?: number;
  rssi?: number;
  snr?: number;
  /**
   * Owning source. Set by the MeshCoreManager that produced the message;
   * persisted into meshcore_messages.sourceId so the row can be filtered
   * per source.
   */
  sourceId?: string;
  /** 'text' (default, DMs + channel) or 'room_post' (room server posts). */
  messageType?: string;
  /** 4-byte CRC from RESP_CODE_SENT — correlates with PUSH_CODE_SEND_CONFIRMED
   *  to confirm delivery. Only set on outgoing DMs (not channels). */
  expectedAckCrc?: number;
  /** Estimated timeout in ms before the message should be considered failed.
   *  Only set on outgoing DMs. */
  estTimeout?: number;
  /**
   * Ack state of one of OUR direct sends, a DM or a room post (#5682):
   *  - `sent`: the radio accepted it and an ack is still awaited.
   *  - `delivered`: the radio pushed `SendConfirmed` for this send's ack CRC.
   *  - `failed`: no ack arrived in the time allowed (a DM after all its
   *    retries, a room post after its one attempt). Not proof it was lost.
   * Unset on everything else, and on a send whose ack tracking was lost to a
   * restart or a disconnect: then nothing more can be known about it.
   * Rebuilt on load from the persisted `message_events` rows.
   */
  deliveryStatus?: 'sent' | 'delivered' | 'failed';
  /** Round trip in ms the radio reported with the ack. */
  roundTripMs?: number;
  /** Repeaters that re-flooded this (outgoing channel) message, inferred by
   *  self-echo correlation (#3700). Best-effort; only set on outgoing channel
   *  messages that were heard re-flooded. `name` is null when the relay hash
   *  couldn't be resolved to a known contact. */
  heardBy?: Array<{ hash: string; name?: string | null; snr?: number | null; hops?: number | null }>;
  /** Hop count for a received message (from path_len); null = direct / unknown.
   *  Room messages carry no path, so this stays null for them. (#3742) */
  hopCount?: number | null;
  /** Raw packed `path_len` byte as reported by the device for a received message
   *  (0xff = direct). Preserved verbatim so the Virtual Node bridge can forward
   *  the real hop count to a companion instead of always "direct" (#3871). */
  pathLen?: number | null;
  /** Relay-hash chain the message traveled, comma-separated (e.g. "a3,7f,02");
   *  null when no path was reported. (#3742) */
  routePath?: string | null;
  /** Scope/region the message was sent with (#3742 Phase 2). `scopeCode` is the
   *  packet's transport_code_1: 0 = sent unscoped, null = no scope info. */
  scopeCode?: number | null;
  /** Region name resolved from `scopeCode` against this source's known scopes;
   *  null = unscoped, or scoped-but-unknown (then the UI shows `#<code-hex>`). */
  scopeName?: string | null;
  /**
   * Decrypt provenance (#5551): set only on a channel message this source
   * decrypted with ANOTHER source's key (a logging repeater). Reads gate the
   * message on access to that key — `utils/meshcoreKeyAccess.ts`.
   */
  keySourceId?: string | null;
  keyChannelIdx?: number | null;
  keyFingerprint?: string | null;
  /**
   * MeshCore packet hash of the received frame (#5357): 16 UPPERCASE hex chars,
   * `calculateMeshCorePacketHash` — the key map.meshcore.com.hr and other
   * MeshCore analyzers use. Set only when the raw frame was matched to this
   * message: channel messages verified by decrypting the frame (companion) or
   * taken from the MQTT envelope's raw bytes; DMs best-effort (sender src_hash
   * + path_len). Undefined for room posts, messages synced from the device's
   * offline queue after a reconnect, outbound messages, and anything unmatched.
   * In-memory/event only — not persisted to meshcore_messages.
   */
  packetHash?: string;
  /**
   * Event-only (#5551): a repeater-decrypted channel message whose sender name
   * matches one of OUR MeshCore nodes. The automation engine treats it as
   * self-originated (#3914), so a reply sent from a sibling companion and
   * overheard by the repeater cannot re-trigger the rule that sent it.
   */
  selfOrigin?: boolean;
  /**
   * Event-only (#6579): a room post pulled again after "Clear stored posts &
   * re-sync" (its post time is not after the clear). It is stored and shown,
   * but no notification, mention alert or automation may act on it: these
   * are old posts, not new ones.
   */
  resynced?: boolean;
  /** Wire sender_timestamp (epoch SECONDS) as stamped by the sender, raw.
   *  (#5512) Persisted for our own sends; a user resend reuses it so repeaters
   *  dedupe the copy. (#5759) Received DM / channel rows and our own DMs carry
   *  it too, as the MC1 reaction hash input. A resendable row is only our own
   *  channel send (see `withResendInfo`). Undefined for rooms and old rows. */
  senderTimestamp?: number;
  /** The allowlisted sender name this own channel send went out under as a raw
   *  packet (#6282). Unset on every other row. A resend of such a row is
   *  rebuilt raw, never sent under the real node name. */
  senderNameOverride?: string | null;
  /** User-initiated resends so far (#5512), counted from persisted `retry`
   *  events marked `userInitiated`, so a restart doesn't reset the cap. */
  resendCount?: number;
  /** When (ms) the latest resend of any kind went out (#5512). Starts the
   *  resend cooldown. */
  lastResendAt?: number;
  /** True while the automated echo-miss retry (#3979) is armed for this
   *  message (#5512). Computed on read; never persisted. */
  autoRetryPending?: boolean;
  /** How many CoreScope observers heard this own send (#7015). */
  observerReport?: MeshCoreObserverReport | null;
}

export interface MeshCoreStatus {
  batteryMv?: number;
  uptimeSecs?: number;

  // Repeater operational stats exposed by SendStatusReq → StatusResponse.
  // Always populated when the remote node is a Repeater or Room Server;
  // typically absent when the target is another Companion since Companion
  // firmware doesn't ship these counters.
  queueLen?: number;
  noiseFloor?: number;
  lastRssi?: number;
  lastSnr?: number;
  packetsRecv?: number;
  packetsSent?: number;
  airTimeSecs?: number;
  sentFlood?: number;
  sentDirect?: number;
  recvFlood?: number;
  recvDirect?: number;
  errors?: number;
  directDups?: number;
  floodDups?: number;
  /** Total receive air time in seconds. Repeater firmware >= v1.8 only. */
  rxAirTimeSecs?: number;
  /** RadioLib CRC/receive error count. Repeater firmware >= v1.12 only. */
  recvErrors?: number;

  // Companion-only fields (radio config etc.). Kept on the interface for
  // backwards compatibility with callers that ask Companion targets for status.
  txPower?: number;
  radioFreq?: number;
  radioBw?: number;
  radioSf?: number;
  radioCr?: number;
}

/**
 * A single channel slot on a MeshCore device. The wire model is just
 * { channelIdx, name, secret(16 bytes) } — see meshcore.js connection.js:605.
 * The secret travels as a hex string in our API for human readability;
 * we re-encode to base64 when mirroring into the shared `channels.psk` column.
 */
export interface MeshCoreChannel {
  channelIdx: number;
  name: string;
  /** 32-char lowercase hex (16 bytes). Empty string if the firmware reports an empty slot. */
  secretHex: string;
}

/**
 * Local-node stats read from the directly-connected node: over the
 * companion-protocol link for a Companion, over the serial CLI `stats-*` verbs
 * for a Repeater (#5533). These never touch the air.
 */
export interface MeshCoreStatsCore {
  batteryMv?: number;
  uptimeSecs?: number;
  errors?: number;
  queueLen?: number;
}

export interface MeshCoreStatsRadio {
  noiseFloor?: number;
  lastRssi?: number;
  lastSnr?: number;
  txAirSecs?: number;
  rxAirSecs?: number;
}

export interface MeshCoreStatsPackets {
  recv?: number;
  sent?: number;
  floodTx?: number;
  directTx?: number;
  floodRx?: number;
  directRx?: number;
  recvErrors?: number | null;
}

/**
 * One LPP telemetry record decoded from a remote `req_telemetry_sync`
 * response. `type` is the raw Cayenne-LPP type id (e.g. 116=voltage,
 * 103=temperature, 104=humidity, 115=barometer, 121=altitude, 136=gps).
 * `value` is whatever the encoder produced — a scalar for single-value
 * types, a dict for multi-axis types like gps.
 */
export interface MeshCoreTelemetryRecord {
  channel: number;
  type: number | null;
  value: number | string | Record<string, number> | number[] | null;
}

/** One slot in a channel-reorder report (#5379). Never carries the secret. */
export interface ChannelReorderSlotReport {
  slot: number;
  /** Channel name, '' for an unnamed channel, null for an empty slot. */
  name: string | null;
  /** True when we could not confirm what the slot holds. */
  unknown?: boolean;
}

/**
 * Outcome of {@link MeshCoreManager.reorderChannels} (#5379).
 *
 * - `unchanged`: the requested order is the current one; nothing was written.
 * - `applied`: the device holds the new order and every stored reference was
 *   remapped.
 * - `rolled_back`: something failed, the original layout was written back and
 *   confirmed by a full re-read. Nothing changed.
 * - `inconsistent`: the rollback itself could not be confirmed. `deviceSlots`
 *   is the best knowledge we have (a fresh read when the device answered).
 *   No channel was removed (see meshcoreChannelReorder.ts), but a channel may
 *   sit in two slots or the wrong one. History and rules were NOT remapped.
 */
export type ChannelReorderResult =
  | { status: 'unchanged' }
  | { status: 'applied'; moves: ChannelMove[]; writes: number; remap: ChannelRemapSummary }
  | { status: 'rolled_back'; error: string; writes: number; rollbackWrites: number }
  | {
      status: 'inconsistent';
      error: string;
      rollbackError: string;
      deviceSlots: ChannelReorderSlotReport[];
    };

export interface MeshCoreDeviceInfo {
  firmwareVer?: number;
  firmwareBuild?: string;
  model?: string;
  ver?: string;
  maxContacts?: number;
  maxChannels?: number;
  blePin?: number;
  repeat?: boolean;
  pathHashMode?: number;
}

// Bridge-shaped command response. The wire vocabulary ("bridge") is preserved
// from the original Python-bridge era so the manager's command surface didn't
// have to change when the native JS backend took over.
interface BridgeResponse {
  id: string;
  success: boolean;
  data?: any;
  error?: string;
}

/**
 * Result of a successful remote-node login (#4094). Firmware >= 1.16 reports the
 * remote's admin permission and firmware version level in the LoginSuccess
 * frame; older firmware omits them (fields left `undefined`). A `null` return
 * from `loginToNode` means the login itself did not succeed.
 */
export interface MeshCoreLoginResult {
  /** Whether the remote node granted admin access. Undefined on legacy firmware. */
  isAdmin?: boolean;
  /** Remote node's FIRMWARE_VER_LEVEL; gates version-locked features in the app. */
  firmwareVerLevel?: number;
  /** Remote node's server timestamp echoed in the login response. */
  serverTimestamp?: number;
  /** Granular ACL-permissions byte (firmware v7+). */
  aclPermissions?: number;
}

/**
 * How a login attempt ended.
 *
 *  - `ok`       — LoginSuccess (0x85).
 *  - `rejected` — LoginFail (0x86): the remote answered and refused the
 *                 password. Deterministic; retrying the same password only
 *                 spends airtime and fills the operator's log with rejections.
 *  - `no_reply` — nothing came back in time. On LoRa this happens routinely on
 *                 a marginal link and says nothing about whether the password
 *                 is correct, so callers must back off rather than conclude.
 */
/**
 * - `ok`: logged in.
 * - `rejected`: the remote answered with an explicit refusal (0x86).
 * - `no_reply`: nothing came back (lossy link, remote offline).
 * - `not_on_device`: the companion does not hold the target in its contact
 *   table, so it could not send the login at all (#5349). Nothing was
 *   transmitted; retrying cannot help until the contact is added.
 */
export type MeshCoreLoginOutcome = 'ok' | 'rejected' | 'no_reply' | 'not_on_device';

/**
 * A login outcome that can also be `cancelled` — the caller aborted it
 * through its AbortSignal (#5400). Only reachable when a signal is passed,
 * so the room-sync scheduler (which passes none) never sees it.
 */
export type MeshCoreLoginRetryOutcome = MeshCoreLoginOutcome | 'cancelled';

/**
 * Live progress of a retrying login (#5400), for the UI's "attempt 2 of 3"
 * line. Carries no password or key material.
 *  - `sending`: attempt `attempt` is being handed to the radio.
 *  - `waiting`: the radio sent it; listening up to `waitMs` for the reply.
 *  - `retrying`: attempt `attempt` got no reply; pausing `pauseMs` first.
 */
export type MeshCoreLoginProgressEvent =
  | { phase: 'sending'; attempt: number; maxAttempts: number }
  | { phase: 'waiting'; attempt: number; maxAttempts: number; waitMs: number }
  | { phase: 'retrying'; attempt: number; maxAttempts: number; pauseMs: number };

/** Options for a cancellable, progress-reporting login. */
export interface MeshCoreLoginOptions {
  /** Aborting stops further attempts and ignores a late reply. */
  signal?: AbortSignal;
  onProgress?: (event: MeshCoreLoginProgressEvent) => void;
  /**
   * #6748: called before each login attempt by automatic jobs; false stops
   * with `cancelled` and sends nothing (the daily flood budget is spent).
   */
  floodGate?: AutoFloodGate;
}

/**
 * #6748: claims one automatic-flood slot for the packet about to be sent.
 * Resolves true when the packet may go out (direct, or a slot was claimed).
 */
export type AutoFloodGate = () => Promise<boolean>;

/** Sleep that ends early (returning false) when `signal` aborts. */
function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Result of `MeshCoreManager.addContactToDevice` (#5349). */
export type AddContactToDeviceResult =
  | { status: 'added'; evicted: string[]; count: number; maxContacts: number | null }
  | { status: 'already_on_device' }
  /** The table is full (or its capacity is unknown): ask the user first. */
  | { status: 'confirm_full'; count: number; maxContacts: number | null }
  /** Blocked: these MeshMonitor favourites lack the device favourite bit. */
  | { status: 'favorites_unprotected'; unprotected: string[] }
  /** The firmware refused: table full and "overwrite oldest" off. */
  | { status: 'table_full'; count: number; maxContacts: number | null }
  /** No known advert type — adding as ADV_TYPE_NONE would bypass favourites. */
  | { status: 'unknown_type' }
  | { status: 'not_found' }
  | { status: 'unavailable' }
  | { status: 'failed'; error: string };

/**
 * Result of `MeshCoreManager.importContactFromToken` (#6370): the add-to-device
 * outcomes, plus `self` when the token names this source's own node.
 */
export type ImportContactTokenResult = AddContactToDeviceResult | { status: 'self' };

/**
 * Bulk "Push to radio" batches (#5502). Each batch reads the radio's contact
 * table twice (before + after) and writes one CMD_ADD_UPDATE_CONTACT per
 * contact, so the bridge timeout scales with the batch.
 */
export const PUSH_CONTACTS_CHUNK = 50;
const PUSH_CONTACTS_BASE_TIMEOUT_MS = 30_000;
const PUSH_CONTACTS_PER_CONTACT_MS = 1_000;

/** A node the bulk push did not add, and why (#5502). */
export interface PushContactsSkipped {
  publicKey: string;
  name: string | null;
  reason: 'ignored' | 'unknown_type' | 'failed';
}

/** Result of `MeshCoreManager.pushContactsToDevice` (#5502). */
export type PushContactsToDeviceResult =
  | {
      status: 'done';
      added: Array<{ publicKey: string; name: string | null }>;
      /** MeshMonitor nodes the radio already held. */
      alreadyOnDevice: number;
      skipped: PushContactsSkipped[];
      /** Eligible nodes left out: no free slot, the limit, or unknown capacity. */
      notAddedNoRoom: number;
      /** Contacts the radio dropped during the push (should stay empty). */
      evicted: string[];
      capacityKnown: boolean;
      maxContacts: number | null;
      freeSlotsBefore: number | null;
      freeSlotsAfter: number | null;
      /** Set when a batch failed part-way. */
      error?: string;
    }
  | { status: 'busy' }
  | { status: 'unavailable' }
  | { status: 'failed'; error: string };

/** MeshMonitor's node list vs the companion's contact table (#5502). */
export interface DeviceContactSyncStatus {
  /** A connected Companion (the only kind with a contact table to sync). */
  available: boolean;
  /** Raw NodePrefs.manual_add_contacts; null when unknown. */
  manualAddContacts: number | null;
  /** Bit 0 clear = the radio stores contacts heard via advert. */
  autoAddEnabled: boolean | null;
  /** MeshMonitor favourites the radio's contact table does not hold. */
  missingFavorites: Array<{ publicKey: string; name: string | null }>;
  deviceContactCount: number;
  /**
   * Whether the radio's contact table has been read since this connection
   * came up. When false (the read timed out and the list was seeded from the
   * DB), `onDevice` is unknown, so `missingFavorites` is empty rather than
   * claiming every favourite is missing.
   */
  deviceContactsKnown: boolean;
  /**
   * Contacts the radio holds that "Remove non-favourite contacts" (#5777)
   * would remove / keep. A favourite on the radio (flags & 0x01) OR in
   * MeshMonitor is kept. Both are 0 until the radio's table has been read.
   */
  removableContactCount: number;
  keptContactCount: number;
}

/** Companion auto-add options (CMD_GET/SET_AUTOADD_CONFIG, #5777). */
export interface AutoAddConfig {
  /** False on firmware that does not know commands 58/59. */
  supported: boolean;
  /** Replace the oldest non-favourite contact when the table is full. */
  overwriteOldest: boolean;
  types: { chat: boolean; repeater: boolean; room: boolean; sensor: boolean };
  /** 0 = no limit, 1 = direct only, N = up to N-1 hops. */
  maxHops: number;
}

export type AutoAddConfigPatch = {
  overwriteOldest?: boolean;
  types?: Partial<AutoAddConfig['types']>;
  maxHops?: number;
};

/**
 * Everything a Companion backup holds, read from the radio over local serial
 * (P16 #6285). NEVER carries the private key or contacts.
 */
export interface MeshCoreBackupSnapshot {
  publicKey: string;
  name: string;
  model?: string;
  firmwareVer?: number;
  firmwareBuild?: string;
  maxChannels?: number;
  radio: { freq: number; bw: number; sf: number; cr: number } | null;
  txPower?: number;
  maxTxPower?: number;
  latitude?: number;
  longitude?: number;
  /** Raw SetOtherParams fields. Telemetry modes are the 2-bit values (0 never, 1 device, 2 always). */
  otherParams: {
    manualAddContactsRaw?: number;
    telemetryModeBase?: number;
    telemetryModeLoc?: number;
    telemetryModeEnv?: number;
    advLocPolicy?: number;
    multiAcks?: number;
  };
  /** null when the firmware does not know commands 58/59. */
  autoAdd: AutoAddConfig | null;
  /** null when DeviceInfo is older than v3 (no PIN reported). */
  blePin: number | null;
  /** Non-empty slots only. */
  channels: Array<{ idx: number; name: string; secretHex: string; scope: string | null }>;
  /** MeshMonitor per-source settings (fixed whitelist). */
  settings: { defaultScope: string; defaultPathHashSize: 1 | 2 | 3; respondToDiscovery: boolean };
}

/** One channel slot to write on restore. */
export interface MeshCoreRestoreChannelSlot {
  idx: number;
  name: string;
  secretHex: string;
  /** undefined leaves the stored scope alone; null/'' clears it. */
  scope?: string | null;
}

export interface MeshCoreRestoreChannelsResult {
  written: number[];
  skipped: Array<{ idx: number; reason: string }>;
  failed: Array<{ idx: number; error: string }>;
}

/** Result of `MeshCoreManager.removeNonFavoriteContacts` (#5777). */
export type RemoveNonFavoritesResult =
  | { status: 'done'; removed: number; kept: number; failed: number; total: number }
  | { status: 'busy' }
  | { status: 'unavailable' }
  | { status: 'failed'; error: string };

/** Minimum time between two "Clear stored posts & re-sync" on one room (#6579). */
export const ROOM_CLEAR_COOLDOWN_MS = 30 * 60_000;

/** Result of `MeshCoreManager.clearRoomPostsAndResync` (#6579). */
export type ClearRoomPostsResult =
  | { status: 'done'; deleted: number; resyncQueued: boolean; clearedAt: number }
  | { status: 'cooldown'; retryAfterMs: number }
  | { status: 'unavailable' }
  | { status: 'not_room' }
  | { status: 'not_on_device' }
  | { status: 'busy' }
  | { status: 'failed'; error: string; contactMissing?: boolean };

/** Result of `MeshCoreManager.removeContactsBulk` (P7a, #6254). */
export type RemoveContactsBulkResult =
  | {
      status: 'done';
      /** Keys removed from the radio AND MeshMonitor. */
      removedFromDevice: string[];
      /** Keys the radio refused or could not reach; removed from MeshMonitor only. */
      removedLocalOnly: string[];
      /** Keys that could not be removed anywhere (DB failure). */
      failed: string[];
      total: number;
    }
  | { status: 'busy' }
  | { status: 'unavailable' };

/**
 * MeshCore Manager class
 * Handles connection and communication with MeshCore devices
 */
/**
 * Parse the value from a repeater CLI `get` reply ("  -> > 22", "> -27.5")
 * (#5496). Returns undefined for a missing, non-numeric or error reply
 * ("Error: ..." / "unknown config"), so the field reads as unknown rather
 * than as 0.
 */
export function parseRepeaterNumber(reply: string | null | undefined, kind: 'int' | 'float'): number | undefined {
  const m = (reply ?? '').match(/>\s*(-?\d+(?:\.\d+)?)\s*$/m);
  if (!m) return undefined;
  const n = kind === 'int' ? parseInt(m[1], 10) : parseFloat(m[1]);
  return Number.isFinite(n) ? n : undefined;
}

class MeshCoreManager extends EventEmitter implements ISourceManager {
  /**
   * The owning source this manager belongs to. Every write the manager
   * performs into `meshcore_nodes` / `meshcore_messages` is stamped with
   * this id. Required since slice 1 of the multi-source MeshCore refactor
   * (migration 056).
   */
  public readonly sourceId: string;

  /** Human-readable name for aggregate status; defaults to sourceId when absent. */
  private sourceName: string;

  /** Config stored by configure() so parameterless start() can connect. */
  private pendingConfig: MeshCoreConfig | null = null;

  private config: MeshCoreConfig | null = null;
  private connected: boolean = false;
  private deviceType: MeshCoreDeviceType = MeshCoreDeviceType.UNKNOWN;
  // Public keys we've already fired a "new node discovered" notification for
  // this session. Guards against re-notifying when a brand-new contact
  // re-advertises before the in-memory contact store reflects it.
  private readonly newNodeAlerts = new NewNodeAlertTracker();
  // Public keys with an Auto Welcome (#6224) in flight — a lock so two discovery
  // events for the same node can't both schedule a greeting. Held across the
  // pre-send delay; released when the deferred send fires or is skipped.
  private welcomingNodes: Set<string> = new Set();
  /** Auto Welcome timers still waiting out the pre-send delay, by lowercased key. */
  private autoWelcomeTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  /** Welcomes decided but not yet sent and recorded; counted against the hourly cap. */
  private autoWelcomeReserved = 0;
  /** Sends each pending welcome reserved (one per channel), by public key; sums to autoWelcomeReserved. */
  private autoWelcomeReservations: Map<string, number> = new Map();
  /** Bumped by cancelPendingAutoWelcomes so in-flight decisions drop. */
  private autoWelcomeEpoch = 0;
  // Public keys first seen WITHOUT a display name, whose "new node"
  // notification is waiting for the name to arrive (#5340). In the default
  // auto-add-contacts mode the firmware reports a newly heard node with a
  // pubkey-only 0x80 push, so the name only shows up on the follow-up
  // get_contacts re-read (or a later advert). Without this set that deferred
  // notification was dropped for good, because by then the contact is known.
  // True while connect() is loading the contact list (DB seed + device
  // get_contacts). Adverts that race ahead of that sync are for contacts we
  // can't yet tell apart from already-known ones, so they must not count as
  // new-node discoveries — otherwise every reconnect could re-notify for known
  // nodes (#5340).
  private newNodeNotifySuppressed: boolean = false;
  // #5534 automation node triggers. False until connect() has loaded the
  // known contact list (DB seed + device get_contacts), and again after
  // disconnect, so the contact-list sync and adverts racing it never fire
  // trigger.nodeDiscovered / trigger.nodeUpdated.
  private nodeTriggersReady: boolean = false;
  // Public keys heard live for the first time but still nameless; their
  // trigger.nodeDiscovered waits for the name (same reason as
  // newNodeAlerts.pending, #5340). Value = the first advert's hash and
  // hop count (#5595), kept together so both describe the same frame.
  private pendingDiscoveryTriggers: Map<string, MeshCoreAdvertOrigin> = new Map();
  // Advert hash per sender public key, from the raw LogRxData frame that
  // precedes the firmware's advert push (#5534). Short-lived; see
  // ADVERT_HASH_TTL_MS.
  // `hadPosition` (#5578): whether that advert frame carried coordinates.
  // `hops` (#5595): relays that frame crossed, from its path_len byte.
  private recentAdvertHashes: Map<string, { hash: string; at: number; hadPosition: boolean; hops: number | undefined; senderSec: number; name: string | undefined }> = new Map();
  private static readonly ADVERT_HASH_TTL_MS = 30_000;
  private static readonly ADVERT_HASH_MAX_ENTRIES = 512;

  // Repeater: direct serial
  private serialPort: InstanceType<typeof import('serialport').SerialPort> | null = null;
  private parser: InstanceType<typeof import('@serialport/parser-readline').ReadlineParser> | null = null;
  /**
   * Serial CLI mutex (#5500). The repeater CLI has no request IDs: a reply is
   * just the lines that follow the echo, so two commands in flight at once
   * steal each other's lines. Every `sendRepeaterCommand` caller chains onto
   * this promise, so the wire only ever carries one command at a time.
   */
  private repeaterCliChain: Promise<unknown> = Promise.resolve();
  /** Commands queued or running on the serial CLI. The neighbours poll skips when > 0. */
  private repeaterCliPending = 0;
  /**
   * True while a secret-bearing command runs on the serial CLI (#6255): its
   * echo, its reply and any line in the short window after it can hold a
   * password or private key, so RX / response logging prints `[redacted]`.
   */
  private repeaterSecretInFlight = false;
  private repeaterSecretLingerUntil = 0;
  /**
   * When the last `->` reply line landed on the serial CLI (#5563). The stall
   * probe skips a tick if this is newer than one interval: a console that just
   * answered is alive, and the probe would only queue behind real work.
   */
  private repeaterLastCliReplyAt: number | null = null;
  /** False when the last `get name` got no reply at all: connect() fails on it (#5563). */
  private repeaterNameAnswered = false;
  /**
   * Set when a Repeater serial link is being recovered (port closed, port
   * error, or stall probe), cleared by disconnect() and by the connect() that
   * lands. While set, that connect() skips the on-start auto-announce, so a
   * flapping USB link can't send an advert per flap (#5563). In-memory on
   * purpose: a process restart is a real start.
   */
  private linkRecoveryReconnect = false;
  /** The repeater's own 64-hex key from `get public.key`. `localNode.publicKey` stays the 'repeater' placeholder. */
  private repeaterPublicKey: string | null = null;
  /** Neighbours poll timer (#5500). Repeater sources only, only while connected. */
  private repeaterNeighborsTimer: ReturnType<typeof setTimeout> | null = null;
  /** In-memory on purpose: survives reconnects so a flapping link can't cause a poll burst. */
  private lastRepeaterNeighborsPollAt: number | null = null;
  /** True once a `MESH_PACKET_LOGGING` RAW line has been seen on this connection. */
  private repeaterPacketStreamSeen = false;
  /** #6220: fewest hops seen per advert packet hash. See `shortestAdvertHops`. */
  private readonly advertHopsByHash = new Map<string, { hops: number; at: number }>();
  /** Flood copies of one advert arrive within seconds; this only bounds memory. */
  private static readonly ADVERT_HOPS_WINDOW_MS = 5 * 60_000;
  private static readonly ADVERT_HOPS_MAX_ENTRIES = 1024;
  /** Pairs `RAW:` log lines with the `RX` line that follows (MESH_PACKET_LOGGING builds). */
  private readonly repeaterPacketPairer = new RepeaterPacketLinePairer((p) => {
    void this.handleRepeaterRawPacket(p);
  });

  // Companion: native JS backend (meshcore.js). sendBridgeCommand delegates here.
  private nativeBackend: MeshCoreNativeBackend | null = null;
  private virtualNodeServer: MeshCoreVirtualNodeServer | null = null;

  // Analyzer Observer publisher (#4457 Phase 2). Companion-only — see
  // startObserver()'s !nativeBackend guard.
  private observerPublisher: MeshCoreObserverPublisher | null = null;
  /**
   * Bound arrow-property listener registered on 'ota_packet' in startObserver()
   * and removed in stopObserver() — same shape as the Virtual Node bridge's
   * onManagerOtaPacket (meshcoreVirtualNodeServer.ts). Kept as a stable
   * reference so on()/off() target the exact same function.
   */
  private readonly onObserverOtaPacket = (data: OtaPacketEvent): void => {
    this.observerPublisher?.handleOtaPacket(data);
  };

  // Heartbeat / auto-reconnect state (Companion native backend, and the
  // Repeater serial stall probe, #5563).
  private _connectionState: MeshCoreConnectionState = 'disconnected';
  /**
   * Last `connected` value sent on the `connection:status` data event, so the
   * automation system events `source-connected` / `source-disconnected` fire
   * once per transition (#6437), not once per reconnect attempt.
   */
  private lastEmittedConnected = false;

  /**
   * Single choke point for every connection-state change. Edge-triggered:
   * entering `connected` raises one connected event, leaving it raises one
   * disconnected event. A reconnect loop (reconnecting -> connecting ->
   * reconnecting ...) never re-raises, because it stays out of `connected`.
   */
  private get connectionState(): MeshCoreConnectionState {
    return this._connectionState;
  }
  private set connectionState(next: MeshCoreConnectionState) {
    const prev = this._connectionState;
    this._connectionState = next;
    const nowConnected = next === 'connected';
    if (nowConnected === this.lastEmittedConnected) return;
    this.lastEmittedConnected = nowConnected;
    dataEventEmitter.emitConnectionStatus(
      {
        connected: nowConnected,
        reason: nowConnected ? 'MeshCore connection established' : `MeshCore connection lost (${prev} -> ${next})`,
      },
      this.sourceId,
    );
  }
  private heartbeatScheduler: HeartbeatScheduler | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatConsecutiveFailures: number = 0;

  /** Coalescing state for `contact_path_updated` pushes. Multiple pushes
   *  within {@link PATH_REFRESH_DEBOUNCE_MS} collapse to a single
   *  refreshContacts() call so a chatty contact churning its route doesn't
   *  thunder the device. The set tracks which pubkeys had pushes during
   *  the window — purely for logging; the refresh fetches everything. */
  private pathRefreshTimer: NodeJS.Timeout | null = null;
  private pathRefreshPendingKeys: Set<string> = new Set();
  /**
   * Keeps the local Companion node's RTC honest. MeshCore stamps every
   * outbound frame (adverts, DMs, and crucially remote-admin `clock sync`
   * commands) with the local node's own clock; if that clock is never set it
   * drifts and poisons those timestamps (issue #3954). We push the server's
   * wall clock on connect and then periodically for the life of the session.
   */
  private deviceTimeSyncTimer: NodeJS.Timeout | null = null;
  private static readonly DEVICE_TIME_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h
  private heartbeatLastSuccessAt: number | null = null;
  private reconnectAttempts: number = 0;
  private nextReconnectAt: number | null = null;
  private shouldReconnect: boolean = false;
  /**
   * True while an *intentional* teardown is in progress (disconnect() or
   * teardownTransportOnly()). Closing the native backend makes meshcore.js emit
   * its own 'disconnected' event; this flag lets the manager's handler tell an
   * operator/heartbeat-driven teardown apart from an unexpected socket drop so
   * it doesn't double-tear-down or fight an in-flight reconnect. Reset in
   * connect() once a fresh attempt begins.
   */
  private intentionalTeardown: boolean = false;

  // MeshCore region/scope (#3667). The device holds a SINGLE global flood
  // scope, asserted via the `set_flood_scope` bridge command before a send.
  // `activeFloodScope` caches the region name currently set on the device
  // (`null` = unscoped, `undefined` = unknown/not-yet-asserted) so we skip the
  // extra round-trip when the next send needs the same scope. `sendScopeLock`
  // serialises the set-scope→send pair per source: because the scope is global
  // and stateful, two concurrent sends with different scopes must not interleave.
  private activeFloodScope: string | null | undefined = undefined;
  private sendScopeLock: Promise<unknown> = Promise.resolve();
  // Serialises the automated flood-advert floor's read-check-send so two
  // automated floods firing together cannot both pass the check.
  private floodAdvertGate: Promise<unknown> = Promise.resolve();
  // Set when a repeater answered `advert.zerohop` with the legacy flood reply
  // (firmware that predates the verb prefix-matches it as `advert`). Further
  // zero-hop requests are refused rather than flooding again. In memory only:
  // after a restart the first zero-hop attempt re-detects it.
  private repeaterZeroHopAdvertUnsupported = false;
  // Known scope/region names for this source (#3742 Phase 2): the candidate set
  // a received message's transport code is matched against to resolve its scope
  // name. Sourced from per-channel scopes + the source default scope. Cached so
  // the synchronous inbound-message path resolves with no DB round-trip;
  // refreshed on connect and whenever a scope changes.
  private knownScopes: Set<string> = new Set();
  /**
   * In-memory copy of this source's MeshCore channel secrets (slot → 16-byte
   * AES key), read from the `channels` table (#5357). The native backend's
   * channel-recv handler is synchronous and has no DB access, so it verifies a
   * channel message against the buffered GRP_TXT frames through
   * {@link resolveChannelSecret}, which reads only this cache. Primed on connect
   * and rebuilt after every channel sync (MeshCore has no channel-change push).
   */
  private channelSecrets: Map<number, Uint8Array> = new Map();

  /**
   * Live state of an on-device channel reorder (#5379), or null when none is
   * running. While set: channel writes, deletes and syncs from other callers
   * are refused, incoming channel messages are filed under the channel's
   * ORIGINAL slot (the remap then moves them with everything else), and
   * channel sends wait for the reorder to finish and follow their channel.
   */
  private channelReorder: {
    original: SlotValue[];
    believed: BelievedSlotValue[];
    done: Promise<ChannelReorderResult>;
  } | null = null;

  /** Cached per-source `meshcoreReceiveOnly`. Sync-readable; refreshed on connect and on settings write. */
  private receiveOnly = false;

  /**
   * Hop-hash width (1-3 bytes) the node stamps on its own floods, or null while
   * unknown (#6441). Cleared at the start of each connect; set by
   * {@link applyDefaultPathHashSize}. The Virtual Node reads it to label the
   * channel messages MeshMonitor sends.
   */
  private sendPathHashSize: 1 | 2 | 3 | null = null;

  // Shared state
  private localNode: MeshCoreNode | null = null;

  /**
   * #6195 device-key capture state. `pkiExportAttempted` guards us to one
   * export attempt per connection (reset on disconnect). `selfPkiPrivateKeyHex`
   * caches our own device private key for the current connection so the DM-echo
   * hot path can derive per-peer secrets without a DB read — set after a
   * successful capture / load, cleared on disconnect. Both are Companion-only.
   */
  private pkiExportAttempted = false;
  private selfPkiPrivateKeyHex: string | null = null;
  private contacts: Map<string, MeshCoreContact> = new Map();
  /** Set once refreshContacts() has read the radio's table this connection (#5502). */
  private deviceContactsKnown = false;
  /** Last "contact table full" (0x90) warning, ms — rate-limits the log (#5349). */
  private lastContactsFullWarnAt = 0;
  private static readonly CONTACTS_FULL_WARN_INTERVAL_MS = 10 * 60 * 1000;
  /**
   * Recently-removed contacts (lowercased publicKey → tombstone-expiry ms).
   * When a contact still lives on the companion's saved-contact list, an
   * advert-triggered or reconnect `get_contacts` re-sync would otherwise
   * re-insert the row we just deleted, so a "Remove" appears to do nothing
   * (#3878). While a key is tombstoned we skip re-adding it on sync; the entry
   * self-expires after TOMBSTONE_TTL_MS so a genuinely re-added contact can
   * come back, and is cleared immediately if the user re-adds it.
   */
  private removedContacts: Map<string, number> = new Map();
  private static readonly TOMBSTONE_TTL_MS = 60 * 60 * 1000; // 1 hour
  /**
   * Collector for an in-flight `discoverNodes()` burst. NODE_DISCOVER_RESP
   * pushes arrive asynchronously over a few seconds; `node_discovered` bridge
   * events feed this so the awaiting call can report how many unique nodes
   * responded and how many were not previously known. Null when idle.
   */
  private activeDiscovery: {
    seen: Set<string>;
    returned: number;
    newCount: number;
    /**
     * Per-node detail for the current burst, in arrival order (#4516). The
     * counts alone told a user "7 nodes, 2 new" without saying *which*, so the
     * signal readings the responder just handed us were thrown away.
     * Keyed by public key to de-duplicate repeat responses from one node.
     */
    nodes: Map<string, MeshCoreDiscoveredNode>;
  } | null = null;
  private messages: MeshCoreMessage[] = [];
  private pendingCommands: Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timeout: NodeJS.Timeout }> = new Map();
  private commandId: number = 0;

  /**
   * Pending outgoing channel sends awaiting self-echo correlation (#3700,
   * #3979). Keyed by message id. Each entry remembers the channel index, send
   * time, and the exact `text` we sent, so an inbound GRP_TXT OTA packet
   * arriving within HEARD_WINDOW_MS can be attributed to the SPECIFIC send whose
   * decrypted plaintext matches — not merely the most recent send. Pruned lazily
   * on each inbound packet and on each new send.
   */
  private pendingChannelSends: Map<string, PendingChannelSend> = new Map();
  /**
   * Own raw sends (#6282) awaiting the radio's copy of their own packet. The
   * radio never marks a `CMD_SEND_RAW_PACKET` packet as seen, so when a repeater
   * re-floods it the companion delivers it back as a NEW channel message from
   * the override name. Keyed `${wireSecond}|${"Name: text"}`; value = expiry ms.
   */
  private ownRawEchoes: Map<string, number> = new Map();

  /**
   * De-dup guard so a single received copy of an echoed channel packet is
   * attributed at most ONCE (#3979). Keyed by {@link channelEchoKey}: the
   * GRP_TXT payload hex (invariant across re-floods) PLUS that copy's relay
   * chain, so copies that reached us over different repeaters each add their
   * repeaters (#6000). Mapped to the time it was attributed and pruned by the
   * heard window, so the map holds at most (sends in window) x (distinct paths
   * heard) entries.
   */
  private attributedChannelEchoes: Map<string, number> = new Map();

  /**
   * Serialises the DB write + broadcast step of channel-echo attribution
   * (#6000). Copies of one message over different paths may now overlap (e.g.
   * `[aa]` then `[aa,bb]`); running them one after another keeps the
   * read-then-insert in `recordHeardRepeater` from racing on the
   * (sourceId, messageId, repeaterHash) unique index.
   */
  private channelEchoAttributionQueue: Promise<void> = Promise.resolve();

  /**
   * Pending outgoing DIRECT MESSAGE sends awaiting self-echo correlation
   * (#6194). Keyed by message id. The DM analogue of {@link pendingChannelSends}:
   * when a nearby repeater re-floods one of OUR DMs, our device hears it back as
   * an inbound TXT_MSG (0x02) OTA packet whose relay-hash chain names the
   * repeaters that carried it. Unlike a channel echo we CANNOT decrypt the body
   * (DMs are PKI-encrypted and we hold no shared key), so the match is made on
   * the packet's 1-byte src/dest hash prefixes plus the time window — see
   * {@link correlateDmEcho}. Each entry remembers the recipient's full public key
   * (to compare its first byte against the echo's `destHash`) and the send time.
   * Pruned lazily on each inbound packet and on each new send. This is purely
   * additive to and independent of the DM ACK/retry machine
   * ({@link pendingDmRetries}).
   */
  private pendingDmSends: Map<string, PendingDmSend> = new Map();

  /**
   * De-dup guard so a single received copy of an echoed DM packet is attributed
   * at most ONCE (#6194), mirroring {@link attributedChannelEchoes}. Keyed by the
   * ENCRYPTED payload hex (we can't decrypt a DM, but repeaters forward the
   * ciphertext byte-for-byte so it is invariant across re-floods) PLUS that
   * copy's relay chain, so copies that reached us over different repeaters each
   * add their repeaters. Mapped to the time it was attributed and pruned by the
   * heard window.
   */
  private attributedDmEchoes: Map<string, number> = new Map();

  /**
   * In-flight DM sends awaiting a `SendConfirmed` ack, keyed by the *current*
   * attempt's firmware `expectedAckCrc` (#3977). If the ack doesn't arrive
   * within `estTimeout` (+margin), the send is retried following the official
   * MeshCore app's cadence (MeshCore FAQ §5.3): resend on the current cached
   * path {@link DM_SAME_PATH_RETRIES} times, then reset the path and resend via
   * flood {@link DM_FLOOD_RETRIES} time(s); learn the new path from whichever
   * ACK arrives (firmware auto-emits `contact_path_updated`, persisted by the
   * existing handler). A single logical send is represented by exactly one
   * entry at a time — the map key is re-pointed to each new attempt's CRC and
   * the original message row is *updated* (not duplicated) so the UI shows one
   * bubble that ends `delivered` on any ACK or `failed` only after all attempts
   * are exhausted.
   */
  /**
   * DM path-attempt log (#6634): ack CRC → the attempt row it settles. Set when
   * an attempt is armed, settled by `send_confirmed` (delivered) or the ack
   * timeout (timeout). `insert` is the pending row's write, awaited before the
   * row is settled so a fast ack cannot race it.
   */
  private dmPathAttemptsByCrc = new Map<number, { messageId: string; attempt: number; armedAt: number; insert: Promise<void> }>();
  private dmPathAttemptsLastPrune = 0;

  private pendingDmRetries: Map<
    number,
    {
      messageId: string;
      toPublicKey: string;
      text: string;
      /** Remaining same-path (current cached route) resends. */
      samePathRetriesLeft: number;
      /** Remaining flood (reset-path) resends after same-path exhausts. */
      floodRetriesLeft: number;
      timer: NodeJS.Timeout;
      /** The ORIGINAL send's wire `senderTimestamp` (epoch seconds, #5202).
       *  Every retry in this cascade reuses this exact value — only `attempt`
       *  advances — so a retransmit reads as the same logical send to the
       *  recipient instead of a brand-new message. */
      senderTimestamp: number;
      /** Attempt number of the send *this pending entry is currently tracking*
       *  (0 = initial send). The next retry sends `attempt + 1` (#5202). */
      attempt: number;
    }
  > = new Map();

  /**
   * Room posts awaiting the room server's ack, keyed by the firmware's
   * `expectedAckCrc` (#5682). One attempt each: the timer only settles the
   * post's shown state when no ack comes. It never resends, so it costs no
   * airtime. Cleared in bulk on disconnect.
   */
  private pendingRoomPostAcks: Map<number, { messageId: string; timer: NodeJS.Timeout }> = new Map();

  /**
   * In-flight AUTOMATED channel sends awaiting a heard-repeater signal (#3979,
   * Part 2). Keyed by the outgoing message id. A channel/broadcast send is an
   * unacked fire-and-forget flood, so we can't tell delivery from a firmware
   * ACK; instead we lean on the Part 1 echo-attribution (#3987): if NO repeater
   * has been heard re-flooding our packet within {@link CHANNEL_RETRY_WINDOW_MS},
   * the message likely reached no one, so we resend it exactly ONCE.
   *
   * This machine is armed ONLY for automated senders (Automation Engine
   * `action.sendMessage`, Auto-Acknowledge, auto-responder, auto-announce, timer
   * triggers) that pass `autoRetryOnMiss=true` AND only when the global
   * {@link meshcoreChannelRetryEnabled} opt-in setting is on. User-initiated
   * sends never arm it. It is DISTINCT from and non-colliding with the DM
   * ack-retry ({@link pendingDmRetries}): the DM path has `toPublicKey` set and
   * keys on the firmware ACK CRC; the channel path has `channelIdx` set (no
   * `toPublicKey`) and keys on the echo-heard signal — mutually exclusive
   * branches of {@link performScopedSend}. Cleared in bulk on disconnect.
   */
  private pendingChannelRetries: Map<
    string,
    {
      text: string;
      channelIdx: number;
      scopeOverride: string | null | undefined;
      /** Remaining resends. Starts at 1 (one-shot); the resend itself never re-arms. */
      retriesLeft: number;
      timer: NodeJS.Timeout;
      /** The ORIGINAL send's wire `senderTimestamp` (epoch seconds, #5202),
       *  reused verbatim on the one-shot resend — the channel frame carries no
       *  `attempt` field, so an identical (sender, timestamp, text) payload is
       *  what lets the normal mesh dedup treat the resend as the same message
       *  rather than a new one. */
      senderTimestamp: number;
    }
  > = new Map();

  // Message limit to prevent unbounded growth
  private static readonly MAX_MESSAGES = 1000;

  /**
   * How long after an automated channel send we wait for a heard-repeater
   * signal before treating the send as a likely miss and resending once
   * (#3979). Matches {@link HEARD_WINDOW_MS} — the echo-attribution window —
   * so the heard-repeater set is fully populated for genuine echoes by the
   * time the timer reads it.
   */
  private static readonly CHANNEL_RETRY_WINDOW_MS = 30_000;

  /**
   * MeshCore GRP_TXT (channel/broadcast text) payload type (0x05). Inbound OTA
   * packets of this type are self-echo candidates for outgoing channel sends.
   */
  private static readonly PAYLOAD_TYPE_GRP_TXT = 0x05;
  /** MeshCore PAYLOAD_TYPE_GRP_DATA — a channel datagram (#6698). */
  private static readonly PAYLOAD_TYPE_GRP_DATA = 0x06;

  /**
   * MeshCore TXT_MSG (direct message) payload type (0x02). Inbound OTA packets
   * of this type are self-echo candidates for outgoing DM sends (#6194).
   */
  private static readonly PAYLOAD_TYPE_TXT_MSG = 0x02;

  /**
   * How long after an outgoing channel send we will attribute an inbound
   * GRP_TXT OTA packet to it as a self-echo (#3700). Bounded so we never
   * credit unrelated later channel chatter. Mirrors the bufferedAt-style
   * staleness window used elsewhere (#3589).
   */
  private static readonly HEARD_WINDOW_MS = 30_000;

  /** Window over which we coalesce `contact_path_updated` pushes into a
   *  single device-side refreshContacts() call. Long enough to absorb a
   *  flurry from one chatty contact churning its route, short enough that
   *  the UI feels live. */
  private static readonly PATH_REFRESH_DEBOUNCE_MS = 1500;

  /**
   * Wall-clock timestamp (ms) of the most recent outbound RF operation
   * for this source. Today only the remote-telemetry scheduler stamps
   * it (after `requestRemoteTelemetry`), but it's intended as the
   * shared throttling primitive for any future scheduled mesh-op on
   * this manager (auto-traceroute, periodic adverts, status sweeps,
   * …). Cross-source: only this manager's value — different sources
   * are different radios.
   */
  private lastMeshTxAt: number = 0;

  /** #6748: recent skipped automatic floods, for the last-24 h counters. In memory. */
  private autoFloodSkips: Array<{ t: number; reason: AutoFloodSkipReason }> = [];

  // Auto-announce scheduler state. announceScheduler holds the recurring
  // trigger (cron or interval) via the shared CronOrIntervalScheduler
  // primitive. lastRunAt is exposed to the UI so operators can confirm the
  // scheduler is actually firing. autoAnnounceAdvertTimer is separate: it is
  // the one-shot delay for the follow-up advert burst and is NOT owned by
  // the scheduler primitive.
  private announceScheduler: CronOrIntervalScheduler | null = null;
  private autoAnnounceLastRunAt: number = 0;
  private autoAnnounceAdvertTimer: NodeJS.Timeout | null = null;

  // Timer-trigger scheduler state. Each configured timer trigger gets
  // either a CronJob (cron mode) or a setInterval handle (interval
  // mode); they're parallel because the UI lets the operator switch
  // modes per-trigger. lastRun is persisted via settings so it survives
  // a process restart and the UI can show "ran 5m ago" reliably.
  private timerTriggerCrons: Map<string, CronJob> = new Map();
  private timerTriggerIntervals: Map<string, NodeJS.Timeout> = new Map();

  // Per-trigger × per-sender cooldown for the auto-responder. Key is
  // `${triggerId}:${pubkeyPrefix}` so two triggers can each answer the
  // same chatty sender without stomping each other's cooldown.
  private autoResponderCooldowns: Map<string, number> = new Map();

  // Auto-acknowledge per-sender cooldown (keyed by sender pubkey prefix).
  // Records the last time we acknowledged a sender so a chatty contact
  // doesn't burn airtime if they spam the trigger phrase.
  private autoAckCooldowns: Map<string, number> = new Map();

  // Auto Ping (#5953): `ping N` DM sessions, Companion sources only. In
  // memory on purpose: a restart ends every session and never resumes one.
  private readonly autoPing: MeshCoreAutoPingController;

  private readonly distanceDeleteScheduler: DistanceDeleteScheduler;

  private readonly autoFavoriteScheduler: MeshCoreAutoFavoriteScheduler;

  constructor(sourceId: string, sourceName?: string) {
    super();
    if (!sourceId) {
      throw new Error('MeshCoreManager requires a sourceId');
    }
    this.sourceId = sourceId;
    this.sourceName = sourceName ?? sourceId;
    this.distanceDeleteScheduler = new DistanceDeleteScheduler(sourceId);
    this.autoFavoriteScheduler = new MeshCoreAutoFavoriteScheduler(sourceId, () => runAutoFavoriteSweepService(this));
    this.autoPing = this.createAutoPingController();
    logger.info(`[MeshCore:${sourceId}] Manager initialized`);
  }

  /** ISourceManager: source type discriminant — drives type guards in sourceManagerTypes.ts. */
  get sourceType(): 'meshcore' {
    return 'meshcore';
  }

  /**
   * Store the connection config so parameterless start() can call connect().
   * Call this before addManager() (which invokes start() automatically).
   */
  configure(cfg: MeshCoreConfig): void {
    this.pendingConfig = cfg;
  }

  /**
   * Update the stored display name used by aggregate getAllStatuses() calls.
   * Call from the source-rename handler so getStatus() stays fresh without
   * requiring a full manager restart.
   */
  setSourceName(name: string): void {
    this.sourceName = name;
  }

  /**
   * ISourceManager: parameterless start — delegates to connect() using the
   * config stored by configure(). If no config has been stored, logs a warning
   * and returns without connecting. Swallows connect()'s boolean; logs result.
   */
  async start(): Promise<void> {
    if (!this.pendingConfig) {
      logger.warn(`[MeshCore:${this.sourceId} (${this.sourceName})] start() called but no config stored — call configure() first`);
      return;
    }
    const ok = await this.connect(this.pendingConfig);
    if (ok) {
      logger.info(`[MeshCore:${this.sourceId} (${this.sourceName})] Auto-connected`);
    } else {
      logger.warn(`[MeshCore:${this.sourceId} (${this.sourceName})] Auto-connect failed`);
    }
  }

  /**
   * ISourceManager: parameterless stop — delegates to disconnect().
   * Does NOT remove this manager from any registry; that is the registry's
   * responsibility. This preserves the "manual disconnect keeps manager
   * registered" semantics required by the /disconnect route.
   */
  async stop(): Promise<void> {
    await this.disconnect();
  }

  /** Start this source's per-source auto-delete-by-distance scheduler (#3901). */
  async startDistanceDeleteScheduler(reason?: DistanceDeleteStartReason): Promise<void> {
    await this.distanceDeleteScheduler.start(reason);
  }

  /** Stop this source's per-source auto-delete-by-distance scheduler (#3901). */
  stopDistanceDeleteScheduler(): void {
    this.distanceDeleteScheduler.stop();
  }

  /**
   * Connect to a MeshCore device
   */
  async connect(config: MeshCoreConfig): Promise<boolean> {
    if (this.connected) {
      logger.warn('[MeshCore] Already connected, disconnecting first');
      await this.disconnect();
    }

    // Captured before anything can clear it: disconnect() resets the flag, and
    // the catch block below calls disconnect() on a failed attempt (#5563).
    const linkRecovery = this.linkRecoveryReconnect;

    this.config = config;
    this.pendingConfig = config; // keep staging field in sync with direct connect() calls
    this.sendPathHashSize = null;

    // Ignore / Block lists (#5408) must be cached before the first message
    // arrives: ingest classifies synchronously.
    await meshcoreMessageFilter.loadSource(this.sourceId);

    // Pre-seed in-memory message cache from DB so history survives restarts.
    // Reset the array first to avoid duplicates on reconnect within the same
    // process (the previous session's messages are already in DB).
    this.messages = [];
    try {
      const stored = await databaseService.meshcore.getRecentMessages(
        MeshCoreManager.MAX_MESSAGES,
        this.sourceId,
      );
      // DB returns newest-first; reverse to oldest-first for the in-memory array.
      this.messages = stored.reverse().map(dbMsg => MeshCoreManager.dbRowToMessage(dbMsg));
      // Enrich with heardBy so relay info survives server restarts (#3813).
      if (this.messages.length > 0) {
        const heardByMap = await databaseService.meshcore.getHeardRepeatersForMessages(
          this.messages.map(m => m.id),
          this.sourceId,
        );
        this.messages = this.messages.map(m => {
          const heard = heardByMap[m.id];
          return heard && heard.length > 0
            ? { ...m, heardBy: heard.map(r => ({ hash: r.repeaterHash, name: r.repeaterName, snr: r.snr, hops: r.hops ?? null })) }
            : m;
        });
        // Resend count + cooldown clock come from persisted events (#5512).
        this.messages = await this.withResendInfo(this.messages);
        // Ack outcome of our DMs and room posts, from persisted events (#5682).
        this.messages = await this.withDeliveryState(this.messages);
      }
    } catch (loadErr) {
      logger.warn(`[MeshCore:${this.sourceId}] Failed to load messages from DB: ${(loadErr as Error).message}`);
      this.messages = [];
    }

    // Prime the known-scope cache so the first received message can resolve its
    // scope name without a DB round-trip (#3742 Phase 2).
    await this.refreshKnownScopes();
    // Same for the channel-secret cache the backend verifies channel messages
    // with (#5357), so messages that arrive before the first channel sync still
    // get their packet hash.
    await this.refreshChannelSecrets();

    logger.info(`[MeshCore] Connecting via ${this.config.connectionType}...`);
    this.connectionState = 'connecting';
    // A fresh attempt begins: clear any leftover teardown guard so the new
    // backend's socket-drop events are treated as real (and so a late event
    // from the previous backend, already nulled, stays suppressed).
    this.intentionalTeardown = false;

    // Receive-only (#4547): re-read the persisted per-source flag before the
    // backend connects and schedulers arm, so every reconnect re-applies it
    // rather than reusing a stale in-memory value from a previous connect().
    // This applies to Repeater/serial sources too, not just Companion, so it
    // must run here rather than inside startNativeBackend().
    await this.refreshReceiveOnly();

    try {
      if (this.config.connectionType === ConnectionType.SERIAL && this.config.firmwareType === 'repeater') {
        // Explicit Repeater mode: use direct serial connection
        const serialAvailable = await loadSerialPort();
        if (!serialAvailable) {
          throw new Error('Serial port support not available — install serialport package for Repeater mode');
        }
        await this.connectSerialDirect();
        this.deviceType = MeshCoreDeviceType.REPEATER;
        logger.info('[MeshCore] Using Repeater mode (direct serial)');
      } else {
        // Companion (default) or TCP: use the native JS backend (meshcore.js).
        await this.startNativeBackend();
        this.deviceType = MeshCoreDeviceType.COMPANION;
      }

      // Get initial info
      await this.refreshLocalNode();
      // A Repeater that answers nothing to `get name` is not connected: the
      // port opened but the console is dead. Accepting it reset the backoff on
      // every attempt and showed a wedged device as "Unknown Repeater" (#5563).
      if (this.deviceType === MeshCoreDeviceType.REPEATER && !this.repeaterNameAnswered) {
        throw new Error('Repeater did not answer `get name` on the serial console');
      }
      // Pre-seed the in-memory contact list from the DB BEFORE the live
      // get_contacts. On a flaky/slow companion the live refresh can return
      // empty or time out (and refreshContacts deliberately won't wipe on
      // empty), which previously left getContacts() — the source for the DM
      // contact list — nearly empty even though the node list (DB-backed) was
      // full. Seeding first means the DM list mirrors the known contacts when
      // the live sync degrades; a successful refresh then replaces it with the
      // device-authoritative list.
      // Adverts that land during this sync are part of the known contact set,
      // not new discoveries — hold new-node notifications until it finishes.
      this.newNodeNotifySuppressed = true;
      try {
        await this.seedContactsFromDb();
        await this.refreshContacts();
      } finally {
        this.newNodeNotifySuppressed = false;
        this.nodeTriggersReady = true;
      }
      // Pull the device's channel list and mirror it into the DB. MeshCore has
      // no push event for channel changes, so re-sync is connect-time and
      // after every local write. Failure here is non-fatal.
      if (this.deviceType === MeshCoreDeviceType.COMPANION) {
        try {
          await this.syncChannelsFromDevice();
        } catch (err) {
          logger.warn(`[MeshCore:${this.sourceId}] syncChannelsFromDevice failed: ${(err as Error).message}`);
        }
      }

      // The port can close while the steps above run. The close handler leaves
      // an in-flight connect() alone, so catch it here (#5563). No await sits
      // between this check and `connected = true`.
      if (this.deviceType === MeshCoreDeviceType.REPEATER && !this.serialPort?.isOpen) {
        throw new Error('Serial port closed during connect');
      }

      this.connected = true;
      void this.sweepStaleTraceRuns();
      this.linkRecoveryReconnect = false;
      // The device's flood scope is unknown right after (re)connect — force the
      // next send to re-assert it (#3667).
      this.activeFloodScope = undefined;
      this.connectionState = 'connected';
      this.heartbeatConsecutiveFailures = 0;
      this.reconnectAttempts = 0;
      this.nextReconnectAt = null;
      // A prior failed attempt (see the catch block below) may have armed
      // shouldReconnect to drive its own retry loop. Reset it here so a
      // successful connect falls back to the heartbeat feature's own opt-in
      // gating for *post-connect* drops, rather than leaving unexpected-
      // disconnect auto-reconnect silently enabled when heartbeat isn't
      // configured for this source.
      this.shouldReconnect = false;
      this.emit('connected', this.localNode);
      // P11 S6: the service skips this source's first connect and only speaks
      // after a drop. Fire-and-forget: must never break connect.
      this.notifyServerConnection(true);
      // Per-source auto-delete-by-distance (#3901) — scoped to this source's
      // own nodes/settings; only runs while connected.
      this.distanceDeleteScheduler.start().catch((err) =>
        logger.error(`[MeshCore:${this.sourceId}] Failed to start distance-delete scheduler:`, err));
      // Per-source auto-favorite sweep (#6224) — favourites active contacts,
      // drops the stale ones it owns; only runs while connected.
      this.autoFavoriteScheduler.start().catch((err) =>
        logger.error(`[MeshCore:${this.sourceId}] Failed to start auto-favorite scheduler:`, err));
      dataEventEmitter.emitMeshCoreStatusUpdated({ connected: true, node: this.localNode }, this.sourceId);
      if (this.localNode) {
        dataEventEmitter.emitMeshCoreLocalNodeUpdated(this.localNode, this.sourceId);
      }
      logger.info(`[MeshCore] Connected to ${this.localNode?.name || 'unknown device'}`);
      // Auto Resend (#6240): pick up own sends from the last hour that still
      // miss the Required Repeater(s) rule. Fire-and-forget.
      void this.armAutoResendForRecentSends().catch((err) =>
        logger.debug(`[MeshCore:${this.sourceId}] Auto Resend sweep failed: ${(err as Error).message}`));

      // #6195: capture this Companion's own device private key (encrypted at
      // rest) so the server can decrypt our echoed DMs for #6194 heard-by
      // disambiguation. Fire-and-forget: a failure must never break connect.
      // P7a (#6254): track the radio's own key independently of that capture,
      // which skips most key changes (no export, no store).
      if (this.deviceType === MeshCoreDeviceType.COMPANION) {
        void this.observeOwnIdentity(this.localNode?.publicKey);
      }
      void this.maybeExportAndStorePkiKey().catch((err) =>
        logger.debug(`[MeshCore:${this.sourceId}] device-key capture failed: ${(err as Error).message}`));

      // Opt-in probe (heartbeatIntervalSeconds > 0). Companion probes the
      // native backend; Repeater probes the serial CLI with `clock` (#5563).
      if (this.nativeBackend || this.deviceType === MeshCoreDeviceType.REPEATER) {
        this.startHeartbeat();
      }

      // Keep the local Companion RTC synced to the server clock so outbound
      // frame timestamps (incl. remote-admin `clock sync`) are accurate (#3954).
      // Safe to call for any device type — it no-ops for non-Companion.
      this.startDeviceTimeSync();

      // Repeater Nodes list (#5500): poll the serial `neighbors` table.
      // No-op for any other device type.
      this.startRepeaterNeighborsPoll();

      // Push the configured default path hash size to the companion's persistent
      // NodePrefs (#4945). Best-effort and Companion-only; a reconnect re-asserts
      // it so the device always matches the MeshMonitor setting. Awaited so the
      // send width is known before the Virtual Node relays its first message (#6441).
      await this.applyDefaultPathHashSize();

      // Start the Virtual Node server (opt-in) now that the local node identity
      // is known — the server synthesizes SelfInfo from it. Non-fatal on error.
      await this.startVirtualNodeServer();

      // Start the Analyzer Observer publisher (opt-in, Companion only, #4457
      // Phase 2). Non-fatal on error — a broker that's down must never block
      // the device link.
      await this.startObserver();

      // Start auto-announce scheduler. Fires once now if announceOnStart is set.
      this.startAutoAnnounce().then(async () => {
        const onStart = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceOnStart')) === 'true';
        const enabled = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceEnabled')) === 'true';
        if (onStart && enabled && linkRecovery) {
          // A recovered serial link is not a start: no advert per flap (#5563).
          logger.info(`[MeshCore:${this.sourceId}] Link recovered; skipping the on-start announce`);
        } else if (onStart && enabled) {
          // Small delay so the device-side AppStart settles before chat goes out.
          setTimeout(() => {
            void this.runAutoAnnounceCycle('on_start').catch((err: Error) =>
              logger.warn(`[MeshCore:${this.sourceId}] on-start announce failed: ${err.message}`));
          }, 2500);
        }
      }).catch(err =>
        logger.warn(`[MeshCore:${this.sourceId}] Failed to start auto-announce: ${(err as Error).message}`),
      );

      // Arm any operator-defined timer triggers.
      this.startTimerTriggers().catch(err =>
        logger.warn(`[MeshCore:${this.sourceId}] Failed to start timer triggers: ${(err as Error).message}`),
      );

      return true;
    } catch (error) {
      // meshcore.js rejects some promises with `undefined` (no Error object),
      // which left the catch logging "Connection failed: undefined" with no
      // actionable signal. Surface whatever we got, with a sentinel for the
      // empty-rejection case so the next report carries usable diagnostics.
      // See discussion #2604.
      const detail =
        error instanceof Error
          ? error.stack ?? error.message
          : error === undefined || error === null
            ? '<meshcore.js rejected without an Error — likely port open / AppStart timeout / library-internal>'
            : String(error);
      logger.error(`[MeshCore] Connection failed: ${detail}`);
      await this.disconnect();
      // disconnect() cleared it; a failed recovery attempt is still a recovery.
      this.linkRecoveryReconnect = linkRecovery;
      // Retry the initial connection attempt with exponential backoff instead
      // of leaving the source stuck disconnected until a manual Connect click
      // (#3918). Unlike Meshtastic TCP — whose transport retries forever by
      // default — MeshCore had no retry path for a failed *first* attempt;
      // the existing reconnect machinery only covered a drop after a
      // successful connect, and only when the opt-in heartbeat feature was
      // configured. disconnect() above reset shouldReconnect to false, so
      // re-arm it here to drive scheduleNextReconnect/attemptReconnect.
      this.shouldReconnect = true;
      this.connectionState = 'reconnecting';
      this.scheduleNextReconnect();
      return false;
    }
  }

  /**
   * Start the Virtual Node TCP server if this source has it enabled. Exposes
   * the connected MeshCore node to the MeshCore mobile app over WiFi (#3535).
   * Idempotent and non-fatal: a bind failure is logged but does not abort the
   * connection.
   */
  private async startVirtualNodeServer(): Promise<void> {
    const vn = this.config?.virtualNode;
    if (!vn?.enabled || this.virtualNodeServer) return;

    try {
      this.virtualNodeServer = new MeshCoreVirtualNodeServer({
        port: vn.port,
        manager: this,
        allowAdminCommands: vn.allowAdminCommands,
        allowPkiExport: vn.allowPkiExport,
        allowPkiImport: vn.allowPkiImport,
        replayMessages: vn.replayMessages === true,
      });
      await this.virtualNodeServer.start();
    } catch (err) {
      logger.error(
        `[MeshCore:${this.sourceId}] Failed to start Virtual Node server on port ${vn.port}: ${(err as Error).message}`,
      );
      this.virtualNodeServer = null;
    }
  }

  /** Stop the Virtual Node server if running. Safe to call when not started. */
  private async stopVirtualNodeServer(): Promise<void> {
    if (!this.virtualNodeServer) return;
    try {
      await this.virtualNodeServer.stop();
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] Virtual Node server stop threw: ${(err as Error).message}`);
    }
    this.virtualNodeServer = null;
  }

  /** Whether the Virtual Node server is currently listening. */
  isVirtualNodeServerRunning(): boolean {
    return this.virtualNodeServer?.isRunning() ?? false;
  }

  /**
   * Start the Analyzer Observer publisher (#4457 Phase 2) if this source has
   * it enabled. Companion-only — the repeater/serial backend never emits
   * 'ota_packet', so a publisher on that backend would sit idle forever.
   * Idempotent and non-fatal: a broker that is down (or misconfigured) must
   * never block the device link. Mirrors startVirtualNodeServer()'s shape.
   */
  private async startObserver(): Promise<void> {
    const obs = this.config?.observer;
    if (!obs?.enabled || this.observerPublisher) return;
    if (!this.nativeBackend) return; // repeater/serial never emits ota_packet

    try {
      this.observerPublisher = new MeshCoreObserverPublisher({
        sourceId: this.sourceId,
        config: obs,
        device: () => ({
          origin: this.localNode?.name || this.sourceName || 'MeshMonitor',
          model: this.localNode?.model,
          // Some firmwares report `ver` with a leading 'v' already (live
          // device: 'v1.15.0-dee3e26') — don't double it up.
          firmwareVersion: this.localNode?.ver
            ? `${this.localNode.ver.startsWith('v') ? '' : 'v'}${this.localNode.ver}${this.localNode.firmwareBuild ? ` (Build: ${this.localNode.firmwareBuild})` : ''}`
            : undefined,
          radio: formatRadioInfo(this.localNode),
          // #4595: the node's own public key from `get_self_info`. Not
          // secret. Only used in `password` auth mode, where there is no
          // signing key to derive the topic public key from.
          publicKey: this.localNode?.publicKey || undefined,
        }),
        // Battery / uptime / noise floor for the analyzer's observer detail
        // (#4556). These read the ATTACHED companion over the local link —
        // no RF — so they're safe on the publisher's refresh interval.
        // Both getters already swallow their own failures and return null, so
        // a device that doesn't answer degrades to a status with no `stats`.
        //
        // The spread assumes MeshCoreStatsCore and MeshCoreStatsRadio have NO
        // overlapping keys (core: batteryMv/uptimeSecs/errors/queueLen; radio:
        // noiseFloor/lastRssi/lastSnr/txAirSecs/rxAirSecs). If a field is ever
        // added to both, radio silently wins here — split the merge instead.
        // Keys with no analyzer-contract equivalent (lastRssi, lastSnr) ride
        // along harmlessly; buildObserverDeviceStats() maps an explicit list
        // and drops everything else.
        stats: async () => {
          const [core, radio] = await Promise.all([this.getStatsCore(), this.getStatsRadio()]);
          if (!core && !radio) return null;
          return { ...core, ...radio };
        },
      });
      this.on('ota_packet', this.onObserverOtaPacket);
      await this.observerPublisher.start();
    } catch (err) {
      logger.error(`[MeshCore:${this.sourceId}] Failed to start Analyzer Observer: ${(err as Error).message}`);
      this.off('ota_packet', this.onObserverOtaPacket);
      this.observerPublisher = null;
    }
  }

  /** Stop the Analyzer Observer publisher if running. Safe to call when not started. */
  private async stopObserver(): Promise<void> {
    if (!this.observerPublisher) return;
    this.off('ota_packet', this.onObserverOtaPacket);
    try {
      await this.observerPublisher.stop();
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] Observer stop threw: ${(err as Error).message}`);
    }
    this.observerPublisher = null;
  }

  /** Analyzer Observer status, or undefined when the observer isn't running for this source. */
  getObserverStatus(): MeshCoreObserverStatus | undefined {
    return this.observerPublisher?.getStatus();
  }

  /**
   * Hot-swap the Analyzer Observer sub-config without bouncing the companion
   * device connection (#4457 Phase 2, WP6). Mirrors reconfigureVirtualNode on
   * MeshtasticManager: stop the current publisher, re-derive the normalized
   * runtime config, and restart only if the source is currently connected.
   *
   * Re-runs `observerConfigFromSource` (rather than trusting the caller's raw
   * block) so the hot-swap path normalizes identically to the boot path — URL
   * normalization, IATA uppercase, audience trim, and the incomplete-block →
   * undefined rule all apply here exactly as they do in
   * `meshcoreConfigFromSource`. Passing the raw block through unnormalized
   * would let an incomplete config start a publisher the boot path would have
   * refused.
   */
  async reconfigureObserver(observer: MeshCoreObserverConfig | undefined): Promise<void> {
    await this.stopObserver();
    if (this.config) {
      const { observerConfigFromSource } = await import('./meshcoreConfig.js');
      this.config.observer = observerConfigFromSource({ observer } as MeshCoreSourceConfig);
    }
    if (this.connected) {
      // startObserver() is a no-op when the normalized config came back
      // disabled/incomplete (its !obs?.enabled guard), so calling it
      // unconditionally here is safe — a disable hot-swap ends with the
      // publisher stopped and nothing restarted.
      await this.startObserver();
    }
  }

  /**
   * Disconnect from the device
   */
  async disconnect(opts: { userInitiated?: boolean } = {}): Promise<void> {
    logger.info('[MeshCore] Disconnecting...');
    // P11 S6: only an operator's Disconnect click notifies. Shutdown, source
    // edits and connect-failure cleanup stay silent. Read before teardown.
    const wasConnected = this.connected;

    // Mark this as an intentional teardown so the native backend's own
    // 'disconnected' event (fired when we close the connection below) isn't
    // mistaken for an unexpected link drop. Stays set until the next connect().
    this.intentionalTeardown = true;

    // Clear reconnect intent first so a pending reconnect closure can't
    // stomp the in-progress teardown.
    this.shouldReconnect = false;
    this.linkRecoveryReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Stop heartbeat before tearing down the transport so a stray probe
    // doesn't fire mid-teardown.
    this.stopHeartbeat();

    // Stop the per-source auto-delete-by-distance scheduler (#3901).
    this.distanceDeleteScheduler.stop();
    // Stop the per-source auto-favorite sweep (#6224).
    this.autoFavoriteScheduler.stop();
    // Drop Auto Welcomes still waiting out their delay (#6224).
    this.cancelPendingAutoWelcomes();

    // Cancel any pending path-refresh — refreshContacts() against a torn-
    // down connection would just log an error.
    this.clearPathRefreshTimer();

    // Stop the periodic local-node RTC sync (#3954).
    this.stopDeviceTimeSync();
    // Write the path links gathered since the last flush. Never throws.
    void meshcorePathLinkRecorder.flushSource(this.sourceId);

    // Stop the Repeater neighbours poll and drop any half-paired RAW line (#5500).
    this.stopRepeaterNeighborsPoll();
    this.repeaterPacketPairer.reset();
    this.repeaterPacketStreamSeen = false;
    // Re-read on the next connect: the port may now reach a different device.
    this.repeaterPublicKey = null;

    // Stop auto-announce + timer-trigger schedulers.
    this.stopAutoAnnounce();
    this.stopTimerTriggers();

    // Stop the Analyzer Observer publisher before the Virtual Node server /
    // native backend go away (#4457 Phase 2) — mirrors the VN server's own
    // teardown-ordering rationale below.
    await this.stopObserver();

    // Stop the Virtual Node server (if running) before tearing down the link
    // and clearing localNode — it reads localNode to answer AppStart.
    await this.stopVirtualNodeServer();

    // Tear down native backend, if active.
    if (this.nativeBackend) {
      try {
        await this.nativeBackend.disconnect();
      } catch (err) {
        logger.debug(`[MeshCore] Native backend disconnect threw: ${(err as Error).message}`);
      }
      this.nativeBackend = null;
    }

    // Close serial port (for Repeater)
    await this.closeSerialDirect();

    // Clear pending commands
    this.rejectPendingCommands();

    // Clear pending DM ack-retry timers (#3977) — a torn-down connection
    // can't reset a path or resend, so don't let a stray timer try.
    for (const [, retry] of this.pendingDmRetries) {
      clearTimeout(retry.timer);
      // Nobody is left to hear the ack, so "awaiting" would never resolve
      // (#5682). Drop to the plain accepted-by-radio reading.
      this.setDeliveryStatus(retry.messageId, undefined);
    }
    this.pendingDmRetries.clear();
    for (const [, pending] of this.pendingRoomPostAcks) {
      clearTimeout(pending.timer);
      this.setDeliveryStatus(pending.messageId, undefined);
    }
    this.pendingRoomPostAcks.clear();

    // Clear pending channel-send auto-retry timers (#3979) — a torn-down
    // connection can't resend, so don't let a stray timer try.
    for (const [, retry] of this.pendingChannelRetries) {
      clearTimeout(retry.timer);
    }
    this.pendingChannelRetries.clear();

    // Auto Resend timers (#6240). The next connect re-arms them from the
    // stored messages; the persisted count and cooldown still apply.
    this.clearAutoResendTimers();

    // Auto Ping sessions (#5953): drop them and their timers. Nothing resumes
    // on the next connect, so a reconnect can never fire a burst of pings.
    this.autoPing.clearAll();

    this.connected = false;
    this.connectionState = 'disconnected';
    this.deviceType = MeshCoreDeviceType.UNKNOWN;
    this.localNode = null;
    // #6195: forget the per-connection device-key capture state so the next
    // connect re-attempts once and the DM hot path never uses a stale key.
    this.pkiExportAttempted = false;
    this.selfPkiPrivateKeyHex = null;
    this.contacts.clear();
    this.deviceContactsKnown = false;
    this.newNodeAlerts.pending.clear();
    this.nodeTriggersReady = false;
    this.pendingDiscoveryTriggers.clear();
    this.recentAdvertHashes.clear();
    this.guestLoggedInNodes.clear();
    this.syncedPushTags = null; // #6695: a new connection starts with no push tags
    this.roomLoggedInNodes.clear();

    this.emit('disconnected');
    dataEventEmitter.emitMeshCoreStatusUpdated({ connected: false }, this.sourceId);
    logger.info('[MeshCore] Disconnected');
    if (opts.userInitiated && wasConnected) this.notifyServerConnection(false);
  }

  /**
   * P11 S6: tell `serverEventNotificationService` the link came up or went
   * down. The service keeps per-source state (first connect and repeated
   * drops are skipped). Fire-and-forget: a failure is logged, never thrown.
   */
  private notifyServerConnection(connected: boolean): void {
    try {
      const p = connected
        ? serverEventNotificationService.notifyNodeConnected(this.sourceId, this.sourceName)
        : serverEventNotificationService.notifyNodeDisconnected(this.sourceId, this.sourceName);
      Promise.resolve(p).catch((err) =>
        logger.debug(`[MeshCore:${this.sourceId}] connection notification failed: ${(err as Error).message}`));
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] connection notification failed: ${(err as Error).message}`);
    }
  }

  /**
   * P11 S7: fire-and-forget traceroute notification for a MeshCore trace or
   * path-discovery result. `from` is the local radio, `to` the contact.
   * `automatic` (scheduled or Automation Engine traces)
   * routes it to the opt-in `notifyOnAutoTrace` preference instead of
   * `notifyOnTraceroute` (4.17.3 review M3).
   */
  private notifyTraceResult(contact: MeshCoreContact | undefined, publicKey: string, routeText: string, automatic: boolean): void {
    try {
      const from = this.localNode?.name || this.sourceName;
      const to = contact?.advName || contact?.name || `${publicKey.substring(0, 8)}…`;
      Promise.resolve(notificationService.notifyTraceroute(from, to, routeText, this.sourceId, this.sourceName, { automatic }))
        .catch((err) => logger.debug(`[MeshCore:${this.sourceId}] trace notification failed: ${(err as Error).message}`));
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] trace notification failed: ${(err as Error).message}`);
    }
  }

  // ============ Native Backend (meshcore.js) ============

  /**
   * Start the native JS backend (meshcore.js). Reads the manager's config;
   * supports USB serial and TCP.
   */
  private async startNativeBackend(): Promise<void> {
    if (!this.config) {
      throw new Error('Native backend: no config');
    }

    const backendConfig =
      this.config.connectionType === ConnectionType.TCP
        ? {
            connectionType: 'tcp' as const,
            tcpHost: this.config.tcpHost,
            tcpPort: this.config.tcpPort,
          }
        : {
            connectionType: 'serial' as const,
            serialPort: this.sanitizeSerialPort(this.config.serialPort || ''),
            baudRate: this.config.baudRate || 115200,
          };

    const backend = new MeshCoreNativeBackend(this.sourceId, backendConfig);
    this.nativeBackend = backend;
    // Channel messages are matched to their raw frame by decrypting it (#5357);
    // the backend reads secrets through this sync lookup, never the DB.
    backend.setChannelSecretResolver((idx) => this.resolveChannelSecret(idx));

    // Native backend emits bridge-shaped push events; route them through
    // the manager's existing event handler.
    backend.on('event', (evt: BridgeShapedEvent) => {
      this.handleBridgeEvent(evt);
    });

    // The underlying meshcore.js connection lost its socket/serial link. Capture
    // the backend instance so a late event from a replaced/torn-down backend is
    // ignored — only the current one drives recovery.
    backend.on('disconnected', () => {
      if (this.nativeBackend !== backend) return;
      void this.handleUnexpectedDisconnect();
    });

    logger.info(`[MeshCore:${this.sourceId}] Starting native backend (meshcore.js)`);
    await this.nativeBackend.connect();
    logger.info(`[MeshCore:${this.sourceId}] Native backend ready`);

    // Apply the "be discoverable" preference so we answer inbound discovery
    // requests once connected (opt-in; default off).
    try {
      const discoverable =
        (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreRespondToDiscovery')) === 'true';
      this.nativeBackend.setRespondToDiscovery(discoverable);
      if (discoverable) {
        logger.info(`[MeshCore:${this.sourceId}] Discovery responder enabled (node is discoverable)`);
      }
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Failed to read meshcoreRespondToDiscovery:`, err);
    }

    // Receive-only (#4547): a freshly-constructed backend starts with its own
    // default (false); push the manager's already-refreshed cached value so it
    // doesn't miss a beat between connect() reading the setting and this
    // backend coming online.
    this.nativeBackend.setReceiveOnly(this.receiveOnly);
  }

  /**
   * Send a bridge-shaped command to the native JS backend. Returns the same
   * BridgeResponse shape the manager's call sites already expect.
   */
  private async sendBridgeCommand(cmd: string, params: Record<string, any>, timeout: number = 30000): Promise<BridgeResponse> {
    if (!this.nativeBackend) {
      throw new Error('Native backend not ready');
    }
    // Receive-only (#4547): command-name aware — this method carries BOTH RF
    // and local serial commands. Fail-closed on unknown names (meshcoreTx.ts).
    if (this.receiveOnly && isRfBridgeCommand(cmd)) {
      throw new TxDisabledError(MESHCORE_RECEIVE_ONLY_MESSAGE);
    }
    return this.nativeBackend.sendCommand(cmd, params, timeout);
  }

  /**
   * Handle unsolicited push events from the native backend (incoming messages,
   * contact updates). sender_timestamp from the MeshCore protocol is Unix
   * epoch in seconds; we convert to milliseconds for JS Date compatibility.
   */
  private handleBridgeEvent(event: { event_type: string; data: any }): void {
    const { event_type, data } = event;

    if (event_type === 'contact_message') {
      const hopCount = decodePathLenHopCount(data.path_len);
      const senderContact = this.resolveContactByPrefix(data.pubkey_prefix);
      // The firmware sends only a 6-byte prefix. Store and emit the contact's
      // full key so the Automation Engine (`trigger.fromId`), node-scoped
      // variables and per-node cooldowns see the same identity as everywhere
      // else (#6790). An unknown sender keeps the prefix.
      const senderKey: string = senderContact?.publicKey ?? data.pubkey_prefix;
      // Ignore / Block (#5408). Block drops the message here: nothing stored,
      // emitted, acked or answered. Ignore stores it but fires nothing.
      const verdict = meshcoreMessageFilter.classify(this.sourceId, {
        fromPublicKey: senderKey,
        fromName: senderContact?.advName ?? senderContact?.name ?? null,
        text: data.text,
        kind: 'dm',
      });
      if (verdict.action === 'block') {
        logger.debug(`[MeshCore:${this.sourceId}] Blocked DM from ${String(data.pubkey_prefix).substring(0, 12)} (${verdict.entryKind})`);
        return;
      }
      // The displayed/stored route is ONLY the per-packet relay-hash chain
      // recovered from LogRxData — the actual hops THIS packet traversed.
      // We deliberately do NOT fall back to the contact's cached outPath here:
      // outPath is the OUTBOUND path from us to the sender, not the inbound
      // route the message took, so showing it would mislead (#3742 review).
      const observedRoute = formatPathHops(data.path_hops);
      // The {ROUTE} auto-ack template keeps the outPath fallback (existing
      // behavior) so an ack can still cite a route when no LogRxData surfaced.
      const ackRoute = observedRoute || senderContact?.outPath || null;
      const scope = resolveMessageScope(data.raw_hex, this.knownScopes);
      const dmWireSec = meshcoreWireSecond(data.sender_timestamp);
      const message: MeshCoreMessage = {
        id: `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`,
        fromPublicKey: senderKey,
        fromName: senderContact?.advName ?? senderContact?.name ?? undefined,
        toPublicKey: this.localNode?.publicKey || 'local',
        text: data.text,
        // Falls back to our own receipt clock when the remote's clock is
        // missing or implausible: drifted into the future, or more than a day
        // behind (a no-RTC node stuck at the firmware 2024 default, #5339) —
        // otherwise a broken sender clock pins this message at a bogus sort
        // position forever. The client sorts and shows DMs and channel
        // messages by `receivedAt` since #5973; `timestamp` still feeds
        // search, export and the room-post order.
        timestamp: plausibleMeshCoreMessageTimeMs(data.sender_timestamp),
        // Our own clock, for ordering. `timestamp` above is the REMOTE's and
        // only whole-seconds, so it cannot order against our ms-precision
        // sends (see components/MeshCore/messageOrder.ts).
        receivedAt: Date.now(),
        snr: data.snr,
        // Correlated from the same buffered LogRxData as snr (#4504). Present
        // only when that correlation succeeded — the UI renders it
        // conditionally rather than showing a placeholder.
        rssi: data.rssi,
        sourceId: this.sourceId,
        hopCount,
        // Raw packed path_len byte (0xff = direct) so the Virtual Node bridge
        // can forward the real hop count to a companion instead of "direct" (#3871).
        pathLen: data.path_len ?? null,
        routePath: observedRoute,
        scopeCode: scope.scopeCode,
        scopeName: scope.scopeName,
        // Best-effort for DMs (src_hash + path_len correlation, #5357).
        packetHash: typeof data.packet_hash === 'string' ? data.packet_hash : undefined,
        // Raw wire second (#5759): the MC1 reaction hash input, kept even when
        // the clock is implausible (`timestamp` above has its own fallback).
        senderTimestamp: dmWireSec ?? undefined,
      };
      const dmOpts: ReceivedMessageOpts = {
        isDM: true,
        hopCount,
        route: ackRoute,
        verdict,
        mc1Hash: mc1HashForDm(data.text, dmWireSec),
        logLine: `[MeshCore:${this.sourceId}] Contact message from ${data.pubkey_prefix} (${data.text.length} chars)`,
      };
      if (isReactionText(data.text)) {
        void this.ingestPossibleReaction(message, {
          ...dmOpts,
          parseBody: data.text,
          peerKey: senderKey,
          reactorKey: senderKey,
        });
      } else {
        this.deliverReceivedMessage(message, dmOpts);
      }
      // A direct message is itself a "we just heard this contact" event —
      // without this, Last Heard/Last Seen only advance on `contact_advertised`
      // pushes or the next refreshContacts() poll, so the Contact Details panel
      // can show a stale "1 day ago" moments after a live DM arrives (#4553).
      if (senderContact) {
        const touchedContact: MeshCoreContact = { ...senderContact, lastSeen: Date.now() };
        this.contacts.set(senderContact.publicKey, touchedContact);
        void this.persistContact(touchedContact);
        this.emit('contacts_updated', { sourceId: this.sourceId, contact: touchedContact });
        dataEventEmitter.emitMeshCoreContactUpdated(touchedContact, this.sourceId);
      }
    } else if (event_type === 'channel_message') {
      // MeshCore channel packets have no sender field on the wire — the sender's
      // device prefixes "Name: " onto the text body. Split it out so the UI can
      // show the sender and the body separately.
      const rawText: string = data.text ?? '';
      // The radio's copy of our own raw override send (#6282): drop it before
      // anything stores, notifies or replies. It would otherwise show as a
      // second bubble from the override name and could trigger Auto-Ack,
      // Auto-Responder, Forwarding or an automation reply loop.
      if (this.isOwnRawEcho(data.sender_timestamp, rawText)) {
        logger.debug(`[MeshCore:${this.sourceId}] Dropped radio copy of own raw send on channel ${data.channel_idx}`);
        return;
      }
      // An MCOimg group datagram (#6680) names its sender in the envelope, not
      // as a "Name: " prefix; its text is the bare im3:/im4: picture.
      const isDatagram = data.datagram === true;
      const prefixMatch = isDatagram ? null : rawText.match(/^([^:\n]{1,32}):\s*(.*)$/s);
      const fromName = isDatagram
        ? (sanitizeMeshCoreName(typeof data.sender_name === 'string' ? data.sender_name : null) ?? undefined)
        : prefixMatch ? prefixMatch[1].trim() : undefined;
      const body = prefixMatch ? prefixMatch[2] : rawText;
      // Ignore / Block (#5408): a channel packet names its sender only in the
      // text, so node entries match on that (spoofable) name.
      const verdict = meshcoreMessageFilter.classify(this.sourceId, {
        fromPublicKey: null,
        fromName: fromName ?? null,
        text: body,
        kind: 'channel',
      });
      if (verdict.action === 'block') {
        logger.debug(`[MeshCore:${this.sourceId}] Blocked channel ${data.channel_idx} message (${verdict.entryKind})`);
        return;
      }
      // Channel messages carry no sender pubkey on the wire, so there
      // is no contact outPath fallback for {ROUTE}. The LogRxData
      // path_hops (when present) is the only source of relay identities.
      const hopCount = decodePathLenHopCount(data.path_len);
      const route = formatPathHops(data.path_hops);
      const scope = resolveMessageScope(data.raw_hex, this.knownScopes);
      // #5379: during an on-device reorder, file under the channel's original slot.
      const channelIdx = this.reorderSafeChannelIdx(data.channel_idx);
      const chWireSec = meshcoreWireSecond(data.sender_timestamp);
      const message: MeshCoreMessage = {
        id: `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`,
        fromPublicKey: MeshCoreManager.channelPublicKey(channelIdx),
        fromName,
        text: body,
        // See the contact_message case above (#5339): falls back to receipt
        // time when the sender's clock is missing or implausible.
        timestamp: plausibleMeshCoreMessageTimeMs(data.sender_timestamp),
        // Our own clock, for ordering. `timestamp` above is the REMOTE's and
        // only whole-seconds, so it cannot order against our ms-precision
        // sends (see components/MeshCore/messageOrder.ts).
        receivedAt: Date.now(),
        snr: data.snr,
        // Correlated from the same buffered LogRxData as snr (#4504). Present
        // only when that correlation succeeded — the UI renders it
        // conditionally rather than showing a placeholder.
        rssi: data.rssi,
        sourceId: this.sourceId,
        hopCount,
        // Raw packed path_len byte (0xff = direct) so the Virtual Node bridge
        // can forward the real hop count to a companion instead of "direct" (#3871).
        pathLen: data.path_len ?? null,
        routePath: route,
        scopeCode: scope.scopeCode,
        scopeName: scope.scopeName,
        // Set only when the backend verified the raw frame by decrypting it (#5357).
        packetHash: typeof data.packet_hash === 'string' ? data.packet_hash : undefined,
        // Raw wire second (#5759), as in the contact_message case.
        senderTimestamp: chWireSec ?? undefined,
        // A sibling source's override name (#6282): ours, so no automation,
        // notification or auto-reply may treat it as a stranger's message.
        ...(isRecentSenderNameOverride(fromName) ? { selfOrigin: true } : {}),
      };
      const chOpts: ReceivedMessageOpts = {
        isDM: false,
        channelIdx,
        hopCount,
        route,
        verdict,
        mc1Hash: mc1HashForChannelWire(rawText, chWireSec),
        logLine: `[MeshCore] Channel ${channelIdx} ${isDatagram ? 'picture datagram' : 'message'} (${data.text.length} chars)`,
        // A picture datagram never triggers an auto-ack, auto-responder or
        // forward: receiving one must not put anything on the air (#6680).
        ...(isDatagram ? { autoReplies: false } : {}),
      };
      const parseBody = rawText.includes(':') ? mc1ChannelBody(rawText) : rawText;
      if (!isDatagram && isReactionText(parseBody)) {
        void this.ingestPossibleReaction(message, { ...chOpts, parseBody, reactorKey: null });
      } else {
        this.deliverReceivedMessage(message, chOpts);
      }
    } else if (event_type === 'room_message') {
      // Room server post (TXT_TYPE_SIGNED_PLAIN). The room's pubkey prefix
      // identifies which room, and the author prefix identifies the poster.
      const roomPubkeyPrefix: string = data.room_pubkey_prefix;
      // The backend sends 8 lowercase hex chars, or '' when it had no raw
      // frame to read the bytes from (#5774). Anything else is not a key:
      // store the author as unknown rather than a string that looks like one.
      const rawAuthorPrefix: string = typeof data.author_pubkey_prefix === 'string' ? data.author_pubkey_prefix : '';
      const authorPrefixHex = /^[0-9a-f]{8}$/i.test(rawAuthorPrefix) ? rawAuthorPrefix.toLowerCase() : '';

      const roomContact = this.resolveContactByPrefix(roomPubkeyPrefix);
      const roomFullKey = roomContact?.publicKey ?? roomPubkeyPrefix;
      const authorContact = authorPrefixHex ? this.resolveContactByPrefix(authorPrefixHex) : undefined;
      const authorFullKey = authorContact?.publicKey ?? (authorPrefixHex || UNKNOWN_ROOM_AUTHOR);
      const authorName = authorContact?.advName ?? authorContact?.name ?? undefined;
      // Ignore / Block (#5408) keys on the post's author, not the room.
      const verdict = meshcoreMessageFilter.classify(this.sourceId, {
        fromPublicKey: authorFullKey,
        fromName: authorName ?? null,
        text: data.text,
        kind: 'room',
      });

      // The raw whole-second post timestamp keys the dedup id below. Fall back
      // to 0 when absent so the id stays deterministic (#6246).
      const roomPostSec = typeof data.sender_timestamp === 'number' ? Math.floor(data.sender_timestamp) : 0;
      const message: MeshCoreMessage = {
        // #6246: a CONTENT-derived id (room + author + post second + text), not a
        // random one, so a room server re-pushing the same post on each login
        // collapses to one row via `insertIgnore` instead of adding a copy per
        // sync. Mirrors the channel/MQTT ingest id.
        id: frameRoomPostId(this.sourceId, roomFullKey, authorPrefixHex, roomPostSec, data.text),
        fromPublicKey: authorFullKey,
        fromName: authorName,
        toPublicKey: roomFullKey,
        text: data.text,
        // See the contact_message case above (#5339): falls back to receipt
        // time when the sender's clock is missing or implausible.
        timestamp: plausibleMeshCoreTimeMs(data.sender_timestamp),
        // Our own clock, for ordering. `timestamp` above is the REMOTE's and
        // only whole-seconds, so it cannot order against our ms-precision
        // sends (see components/MeshCore/messageOrder.ts).
        receivedAt: Date.now(),
        snr: data.snr,
        sourceId: this.sourceId,
        messageType: 'room_post',
        // A room post carries no wire second on the message: it is never parsed
        // or hashed as a reaction (#5761 invariant). The dedup id above already
        // folds in `roomPostSec`, so it needs no field here.
      };
      if (verdict.action === 'allow') {
        // Gate the emit on a real insert (#6246): a repeated post returns false
        // from insertMessage, so it fires no `message` event, no automations,
        // and no mention notifications a second time. The channel path (#5040
        // Phase 4) already does this. `handleBridgeEvent` stays synchronous, so
        // the gate rides a `.then` rather than an await.
        void this.addMessage(message).then(async stored => {
          if (!stored) {
            logger.debug(`[MeshCore:${this.sourceId}] Duplicate room post from ${authorPrefixHex} in room ${roomPubkeyPrefix} — dropped`);
            return;
          }
          // #6579: after "Clear stored posts & re-sync" the room pushes back
          // every post it still holds. Show them, but quietly: a post stamped
          // at or before the clear is old, so it raises no notification,
          // mention alert or automation.
          if (await this.isRoomResyncReplay(roomFullKey, roomPostSec)) {
            dataEventEmitter.emitMeshCoreMessage({ ...message, resynced: true }, this.sourceId);
            return;
          }
          this.emit('message', message);
          dataEventEmitter.emitMeshCoreMessage(message, this.sourceId);
        });
      } else if (verdict.action === 'ignore') {
        void this.addMessage(message).then(stored => {
          if (stored) this.emitIgnoredMessage(message);
        });
      } else {
        logger.debug(`[MeshCore:${this.sourceId}] Blocked room post from ${authorPrefixHex} (${verdict.entryKind})`);
      }
      // Track newest post timestamp for sync-since and UI display. Advanced
      // for a blocked post too: otherwise the next sync asks the room for the
      // same post again, spending airtime to drop it again (#5408).
      databaseService.meshcore.updateLastRoomPostAt(this.sourceId, roomFullKey, message.timestamp)
        .catch(err => logger.warn(`[MeshCore:${this.sourceId}] Failed to update lastRoomPostAt:`, err));
      logger.debug(`[MeshCore:${this.sourceId}] Room post from ${authorPrefixHex} in room ${roomPubkeyPrefix} (${data.text.length} chars)`);
    } else if (event_type === 'contact_advertised' || event_type === 'contact_added') {
      const publicKey: string = data.public_key;
      // The serial link has no checksum, so a frame spliced by dropped bytes
      // can parse as an advert whose name and type are binary junk. Drop it
      // rather than create a phantom node or overwrite a real name.
      const corruptReason = publicKey ? isCorruptMeshCoreContactRecord(data) : null;
      if (corruptReason) {
        logger.warn(
          `[MeshCore:${this.sourceId}] Ignoring corrupt ${event_type} frame for ${publicKey.substring(0, 16)}… (${corruptReason})`,
        );
      } else if (publicKey) {
        // A live advert means this node is genuinely back — lift any removal
        // tombstone so it syncs normally again (#3878). The reporter's gone
        // room server never adverts, so it stays suppressed.
        this.clearContactTombstone(publicKey);
        // #5534: hash of the advert frame that caused this push, if the raw
        // LogRxData copy arrived just before it.
        const recentAdvert = this.takeRecentAdvert(publicKey);
        const advertOrigin: MeshCoreAdvertOrigin | undefined = recentAdvert
          ? { packetHash: recentAdvert.hash, hops: recentAdvert.hops }
          : undefined;
        // #6273: the firmware pushed this advert, so it already checked the
        // signature and the replay rule. Sample the sender's clock from the raw
        // copy we stashed. Passive; the local node is read from the device itself.
        if (recentAdvert && event_type === 'contact_advertised') {
          void this.sampleAdvertClock(publicKey, recentAdvert.senderSec, recentAdvert.at);
        }
        // Captured before the set below: a contact we didn't already know about
        // is a genuine new-node discovery. Bulk contact-list sync populates
        // this.contacts directly (not via this event), so a first connect
        // against a device with many saved contacts won't storm notifications.
        const wasKnown = this.contacts.has(publicKey);
        const existing = this.contacts.get(publicKey) ?? { publicKey };
        const updated: MeshCoreContact = {
          ...existing,
          publicKey,
          // `||` not `??`: zero-hop repeaters (and some firmware builds) emit
          // `contact_advertised` with adv_name === "", which `??` would pass
          // through and overwrite the known name with an empty string (#3756).
          advName: sanitizeMeshCoreName(data.adv_name) || existing.advName,
          advType: data.adv_type ?? existing.advType,
          lastAdvert: data.last_advert ?? existing.lastAdvert,
          latitude: data.latitude ?? existing.latitude,
          longitude: data.longitude ?? existing.longitude,
          // #5578. The raw advert frame is the only sure evidence: the
          // firmware keeps a stored contact's old coordinates when a later
          // advert has none (BaseChatMesh::onAdvertRecv), and the 0x80 push
          // carries the public key alone. Without the frame, only a full
          // NewAdvert payload (0x8A, built from this one advert) says
          // anything; otherwise keep what we knew.
          lastAdvertHadPosition: recentAdvert
            ? recentAdvert.hadPosition
            : event_type === 'contact_added'
              ? advertHasPosition(data.latitude, data.longitude)
              : existing.lastAdvertHadPosition,
          lastSeen: Date.now(),
          // Firmware sends 0x80 (contact_advertised) only for a contact it
          // stored, and 0x8A (contact_added) only for one it did NOT store
          // (#5349) — so this is the authoritative "in the radio's table" bit.
          onDevice: event_type === 'contact_advertised',
        };
        this.contacts.set(publicKey, updated);
        // Keep an Ignore / Block entry's name snapshot current (#5408).
        meshcoreMessageFilter.noteAdvertName(this.sourceId, publicKey, updated.advName);
        // Mirror to meshcore_nodes so per-source consumers (telemetry
        // scheduler, REST queries) see the contact's advType. Without
        // this, the table only gets stub rows from setNodeTelemetryConfig
        // and the scheduler can never classify a target as a repeater.
        // See https://github.com/Yeraze/meshmonitor/issues/3092.
        void this.persistContact(updated);
        this.emit('contacts_updated', { sourceId: this.sourceId, contact: updated });
        dataEventEmitter.emitMeshCoreContactUpdated(updated, this.sourceId);
        // #5534 automation triggers: first live sighting → nodeDiscovered;
        // a known node whose name/position/type changed → nodeUpdated.
        if (!wasKnown) {
          this.noteNodeDiscovered(updated, advertOrigin);
        } else {
          this.noteNodeTriggerChange(existing, updated, advertOrigin);
        }
        // A key first seen without a name is parked in
        // newNodeAlerts.pending; a later named advert resolves it (#5340).
        if (!this.newNodeNotifySuppressed
          && (!wasKnown || this.newNodeAlerts.pending.has(publicKey))) {
          void this.notifyNewNodeDiscovered(updated);
        }
        // Re-read the device's contact list (a local, zero-airtime, debounced
        // get_contacts) when the push can't tell us the contact's current name:
        //  - no name or type yet: a brand-new node (#3646), or a known but
        //    nameless stub that discovery pre-created (#3820);
        //  - a 0x80 push for a stored contact carries only the public key, so a
        //    renamed node keeps its old name (#6512). The raw advert frame
        //    stashed just before the push holds the name; re-read when that
        //    name differs from ours, or when no frame was seen. We never take
        //    the name from the raw copy: the firmware checks the signature, we
        //    don't, and the serial link has no checksum.
        // Firmware drops nameless adverts (BaseChatMesh), so the device has the
        // real name by now. NOTE (#3820): this relies on discovery storing
        // lastAdvert≈0 so the repeater's next advert isn't replay-dropped.
        const pushHasNoName = event_type === 'contact_advertised' && !sanitizeMeshCoreName(data.adv_name);
        const nameMayHaveChanged = pushHasNoName && (!recentAdvert || recentAdvert.name !== updated.advName);
        if (!updated.advName || updated.advType === undefined || nameMayHaveChanged) {
          this.schedulePathRefresh(publicKey);
        }
        logger.debug(`[MeshCore] ${event_type} for ${publicKey} (${data.adv_name ?? ''})`);
      }
    } else if (event_type === 'contact_deleted') {
      // 0x8F: the firmware evicted this contact to make room for a new one
      // ("overwrite oldest" is on; it never evicts a favourite). Keep the row
      // — the node still exists on the mesh — but mark it as no longer in the
      // radio's table so the UI stops offering login/status on it (#5349).
      const publicKey = String(data.public_key ?? '').toLowerCase();
      const existing = publicKey ? this.contacts.get(publicKey) : undefined;
      logger.info(
        `[MeshCore:${this.sourceId}] Radio evicted contact ${publicKey.substring(0, 12)}… from its full contact table`,
      );
      if (existing) {
        const updated: MeshCoreContact = { ...existing, onDevice: false };
        this.contacts.set(publicKey, updated);
        this.emit('contacts_updated', { sourceId: this.sourceId, contact: updated });
        dataEventEmitter.emitMeshCoreContactUpdated(updated, this.sourceId);
      }
    } else if (event_type === 'contacts_full') {
      // 0x90: an advertised node could not be stored — the table is full and
      // "overwrite oldest" is off. It still arrives as a 0x8A (onDevice=false).
      // Warn at most once per window so a busy mesh doesn't flood the log.
      if (Date.now() - this.lastContactsFullWarnAt >= MeshCoreManager.CONTACTS_FULL_WARN_INTERVAL_MS) {
        this.lastContactsFullWarnAt = Date.now();
        logger.warn(
          `[MeshCore:${this.sourceId}] The radio's contact table is full — newly heard nodes are not being ` +
          `stored and cannot be logged in to or messaged until added (remove unused contacts, or add them explicitly).`,
        );
      }
    } else if (event_type === 'cli_reply') {
      // Remote-admin: a contact message with txtType=CliData. Routed here by
      // the native backend so CLI output never lands in the chat log. We
      // resolve the first pending sendCliCommand whose target pubkey prefix
      // matches the sender — there is no request ID in the MeshCore protocol,
      // so per-pubkey serialization is the only sound correlation strategy.
      const prefix = String(data.pubkey_prefix ?? '').toLowerCase();
      const replyText = String(data.text ?? '');
      const pending = this.pendingCliReplies.get(prefix);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingCliReplies.delete(prefix);
        pending.resolve(replyText);
        logger.debug(
          `[MeshCore:${this.sourceId}] CLI reply from ${prefix} (${replyText.length}B, ${Date.now() - pending.sentAt}ms)`,
        );
      } else {
        // No in-flight command for this sender. Most likely a late reply
        // after a client-side timeout; surface for debugging but don't
        // route it into the chat log either.
        logger.debug(
          `[MeshCore:${this.sourceId}] Unmatched CLI reply from ${prefix}: ${replyText.substring(0, 80)}`,
        );
      }
    } else if (event_type === 'send_confirmed') {
      // An Auto Ping (#5953) ping? Its RTT is the trip time. Our pings arm no
      // retry, so the bookkeeping below only marks the bubble delivered.
      this.autoPing.handleSendConfirmed(data.ack_code, data.round_trip_ms);
      if (typeof data.ack_code === 'number') this.settleDmPathAttempt(data.ack_code, 'delivered');
      // Ack arrived in time — cancel the auto-retry timer (#3977) so a
      // stale-path resend doesn't fire after the fact.
      const retryPending = this.pendingDmRetries.get(data.ack_code);
      if (retryPending) {
        clearTimeout(retryPending.timer);
        this.pendingDmRetries.delete(data.ack_code);

        // Delivery-diagnostics timeline (#4816 Phase 3): the ack_code resolves
        // to the ORIGINAL message's stable id (retry re-keys the map but keeps
        // messageId), so this is the single positive-ack seam for a MeshCore
        // DM. provenance 'reported' (the device told us), roundTripMs in detail.
        this.recordMessageEvent(
          retryPending.messageId,
          'delivered',
          'reported',
          data.round_trip_ms != null ? JSON.stringify({ roundTripMs: data.round_trip_ms }) : undefined,
        );
      }
      this.noteSendConfirmed(data.ack_code, data.round_trip_ms, retryPending?.messageId);
      this.emit('send_confirmed', {
        sourceId: this.sourceId,
        ackCode: data.ack_code,
        roundTripMs: data.round_trip_ms,
      });
      dataEventEmitter.emitMeshCoreSendConfirmed(
        { ackCode: data.ack_code, roundTripMs: data.round_trip_ms },
        this.sourceId,
      );
      logger.debug(
        `[MeshCore:${this.sourceId}] Send confirmed: RTT=${data.round_trip_ms}ms`,
      );
    } else if (event_type === 'contact_path_updated') {
      const publicKey: string = data.public_key;
      if (publicKey) {
        // The firmware's PUSH_CODE_PATH_UPDATED frame body is just the
        // pubkey — the new path bytes live on the contact record itself,
        // so we have to re-read the contact list to actually learn them.
        // meshcore.js doesn't expose CMD_GET_CONTACT_BY_KEY yet (the only
        // single-contact fetcher in the firmware), so refreshContacts()
        // is what's available. Coalesce pushes in a debounce window so a
        // chatty contact churning its route doesn't thunder the device.
        this.schedulePathRefresh(publicKey);
        logger.debug(`[MeshCore] contact_path_updated for ${publicKey} (refresh scheduled)`);
      }
    } else if (event_type === 'path_discovery_response') {
      // 0x8D push from CMD 52 — carries the actual bidirectional path
      // bytes so we can update the contact directly without a device
      // round-trip. The pubkey_prefix is 6 bytes; resolve to full key.
      const prefix: string = data.pubkey_prefix;
      const outHops: number = data.out_path_len ?? 0;
      const outPathHex: string = data.out_path_hex ?? '';
      const outHashSize: number = data.out_hash_size ?? 1;
      const inHops: number = data.in_path_len ?? 0;
      const inPathHex: string = data.in_path_hex ?? '';

      const contact = this.resolveContactByPrefix(prefix);
      if (!contact) {
        logger.warn(`[MeshCore] path_discovery_response for unknown prefix ${prefix}`);
        return;
      }

      const formatPathHex = (hex: string, hashSize: number): string => {
        if (!hex) return '';
        const bytes: string[] = [];
        for (let i = 0; i < hex.length; i += hashSize * 2) {
          bytes.push(hex.substring(i, i + hashSize * 2));
        }
        return bytes.join(',');
      };

      const outPathFormatted = formatPathHex(outPathHex, outHashSize);
      const updated: MeshCoreContact = {
        ...contact,
        outPath: outPathFormatted || null,
        pathLen: outHops,
        lastSeen: Date.now(),
        pathDiscoveredAt: Date.now(),
      };
      this.contacts.set(contact.publicKey, updated);
      void this.persistContact(updated);
      // #5534: a changed route fires trigger.nodeUpdated (path fields).
      this.noteNodeTriggerChange(contact, updated, undefined);
      this.emit('contacts_updated', { sourceId: this.sourceId, contact: updated });
      dataEventEmitter.emitMeshCoreContactUpdated(updated, this.sourceId);
      logger.debug(
        `[MeshCore] Path discovery response for ${contact.publicKey.substring(0, 16)}…: ` +
        `out=${outHops} hops [${outPathFormatted}], in=${inHops} hops [${formatPathHex(inPathHex, data.in_hash_size ?? 1)}]`,
      );
      this.notifyTraceResult(
        contact,
        contact.publicKey,
        formatMeshCorePathDiscovery(outHops, outPathFormatted, inHops),
        this.takeDiscoveryWasAutomatic(contact.publicKey),
      );
    } else if (event_type === 'node_discovered') {
      // 0x8E NODE_DISCOVER_RESP from an active discovery burst (CMD 55).
      // The native backend already registered the node on the device; here
      // we mirror it into MeshMonitor's contact store (so it shows up in the
      // UI) and tally the in-flight discovery session for the result toast.
      // A discovery response carries only the key, type, and SNR — name and
      // position arrive later via the normal advert path.
      const publicKey: string = data.public_key;
      if (publicKey) {
        const isNew = !this.contacts.has(publicKey);
        const existing = this.contacts.get(publicKey) ?? { publicKey };
        const updated: MeshCoreContact = {
          ...existing,
          publicKey,
          advType: data.adv_type ?? existing.advType,
          lastSeen: Date.now(),
        };
        this.contacts.set(publicKey, updated);
        void this.persistContact(updated);
        // #5534: the node answered our discovery sweep, so it was heard live.
        // No advert frame here, so no packet hash.
        if (isNew) this.noteNodeDiscovered(updated, undefined);

        const emitContact = (contact: MeshCoreContact) => {
          this.emit('contacts_updated', { sourceId: this.sourceId, contact });
          dataEventEmitter.emitMeshCoreContactUpdated(contact, this.sourceId);
        };
        if (updated.advName || updated.name) {
          emitContact(updated);
        } else {
          // A re-discovered node (delete → "Discover Repeaters") comes back
          // with no name — discovery responses carry only key+type. But the
          // persisted meshcore_nodes row survives a contact delete, so the
          // server still knows the name. Backfill it from the DB before the
          // first emit, otherwise the UI shows "Unknown" until a later passive
          // advert (or a manual page reload re-reading the snapshot) supplies
          // it. (#3858 follow-up)
          void (async () => {
            let toEmit = updated;
            try {
              const dbNode = await databaseService.meshcore.getNodeByPublicKeyAndSource(
                publicKey,
                this.sourceId,
              );
              if (dbNode?.name) {
                toEmit = { ...updated, advName: dbNode.name };
                this.contacts.set(publicKey, toEmit);
              }
            } catch (err) {
              logger.warn(
                `[MeshCore:${this.sourceId}] discover name backfill failed for ` +
                `${publicKey.substring(0, 16)}…: ${(err as Error).message}`,
              );
            }
            emitContact(toEmit);
          })();
        }

        // A discovery response carries only key+type — name and position aren't
        // included. For a newly-seen node, pull the full contact record
        // (debounced) so those fields populate without a manual reconnect
        // (#3646) rather than waiting on a later passive advert that may not
        // carry them either.
        if (isNew) {
          this.schedulePathRefresh(publicKey);
        }

        // Tally the burst, de-duplicating repeated responses from the same node.
        if (this.activeDiscovery && !this.activeDiscovery.seen.has(publicKey)) {
          this.activeDiscovery.seen.add(publicKey);
          this.activeDiscovery.returned++;
          if (isNew) this.activeDiscovery.newCount++;
          // Name is resolved when the burst is reported, not here: a discovery
          // response carries no name, and the ANON_REQ OWNER pass that fetches
          // one runs after the collection window closes.
          this.activeDiscovery.nodes.set(publicKey, {
            publicKey,
            name: null,
            advType: data.adv_type ?? null,
            snr: typeof data.snr === 'number' ? data.snr : null,
            snrToNode: typeof data.snr_to_node === 'number' ? data.snr_to_node : null,
            rssi: typeof data.rssi === 'number' ? data.rssi : null,
            isNew,
          });
        }
        logger.debug(
          `[MeshCore:${this.sourceId}] Discovered node ${publicKey.substring(0, 16)}… ` +
          `(type=${data.adv_type}, snr=${data.snr}, ${isNew ? 'new' : 'known'})`,
        );
      }
    } else if (event_type === 'telemetry_push') {
      // #6695: a subscribed node pushed telemetry. Receive-only: sends nothing.
      void import('./services/meshcoreTelemetrySubscriptionService.js')
        .then(({ getMeshCoreTelemetrySubscriptionService }) =>
          getMeshCoreTelemetrySubscriptionService()?.handlePush(this, data))
        .catch((err: Error) => logger.warn(`[MeshCore:${this.sourceId}] telemetry push handling failed: ${err.message}`));
    } else if (event_type === 'trace_data') {
      // #5722: a completed TRACE this radio heard (a reply to one we sent, or
      // one it overheard). Store the per-hop SNRs. Receive-only: sends nothing.
      this.storeTraceData(data);
    } else if (event_type === 'ota_packet') {
      // Self-echo correlation for channel "heard repeaters" (#3700) runs on the
      // raw OTA data FIRST, independent of the opt-in packet monitor, so it
      // works regardless of the monitor setting.
      void this.correlateChannelEcho(data);
      // DM "heard repeaters" correlation (#6194): the direct-message analogue,
      // matching a re-flooded copy of one of our DMs on its 1-byte src/dest
      // hash prefixes (we can't decrypt the body). Receive-only: sends nothing.
      void this.correlateDmEcho(data);
      // Re-emit the raw OTA packet as a plain EventEmitter event so the MeshCore
      // Virtual Node can bridge it to connected apps as a LogRxData(0x88) push
      // (#3963). Deliberately NOT gated on the packet-monitor setting: a feed
      // consumer like Remote-Terminal's channel finder wants every packet even
      // when MeshMonitor's own packet log is off. Fields used downstream:
      // `snr` (dB), `rssi` (dBm), `raw_hex` (whole OTA frame).
      this.emit('ota_packet', data);
      // Full OTA packet metadata for the MeshCore Packet Monitor. Capture is
      // opt-in; gate persistence on the setting so we don't write a row for
      // every received packet unless the user has turned the monitor on.
      void this.handleOtaPacket(data);
      // #6159: decrypt GRP_TXT the Companion heard OTA against MeshCore virtual
      // channels (#5552) and any other source's channel key the viewer may read
      // — the same keys the Repeater RAW path uses. A channel SET on this radio
      // is delivered as a normal channel message, so those are skipped (no
      // double-store). Receive-only: stores/displays only, sends nothing. NOT
      // gated on the packet-monitor setting — virtual-channel decrypt is the
      // feature, independent of the raw packet log.
      void this.ingestCompanionGroupText(data);
      // Cross-source "heard here" links (#5561): this companion hearing one
      // of our OTHER MeshCore sources (a signed zero-hop advert, or a flood
      // whose last hop matches). Independent of the packet-monitor setting.
      // Never throws into this path; sends nothing; emits nothing.
      void maybeRecordMeshCoreLink({
        sourceId: this.sourceId,
        receiverKind: 'local',
        receiverPubKey: this.localNode?.publicKey?.toLowerCase() ?? null,
        event: data ?? {},
      });
      // Coverage Report (#5277 P3): local companions record ADVERT
      // receptions ALWAYS (D8), independent of `meshcore_packet_log_enabled`
      // — receive-only mode does not matter either. Not reached for
      // repeater/serial sources: they never emit `ota_packet` at all (D9,
      // see the guard at the top of `startObserver()`), so no source-type
      // check is needed here. Never throws into this path; never sends
      // anything on the mesh.
      if (data?.payload_type === MESHCORE_PAYLOAD_ADVERT) {
        this.recordRecentAdvertHash(data?.raw_hex);
        // Direct RF Contacts (#6210): a signed zero-hop advert this companion
        // heard. Adverts are the only frames that name their sender in full.
        // Receive-only; coalesced in memory; never throws into this path.
        void maybeRecordMeshCoreDirectRf({
          sourceId: this.sourceId,
          localPubKey: this.localNode?.publicKey ?? null,
          event: data,
        });
        void maybeRecordMeshCoreCoverageReception({
          sourceId: this.sourceId,
          receiverKind: 'local',
          receiverPubKey: this.localNode?.publicKey?.toLowerCase() ?? null,
          receiverPosition: async () => ({
            lat: this.localNode?.latitude ?? null,
            lon: this.localNode?.longitude ?? null,
          }),
          event: data,
        });
      }
    } else {
      logger.debug(`[MeshCore] Unknown push event: ${event_type}`);
    }
  }

  /**
   * Persist and broadcast a parsed OTA packet for the MeshCore Packet
   * Monitor. No-op unless the user has enabled `meshcore_packet_log_enabled`.
   * Best-effort: capture failures must never break the message stream.
   */
  private async handleOtaPacket(data: any): Promise<void> {
    // Walkabout (#5891 P1): tag this hearing with the phone's latest fix. First,
    // before the packet-log gate. Receive-only; synchronous, writes fire-and-forget.
    // A repeater's own key is not `localNode.publicKey` (a placeholder).
    walkaboutService.maybeCaptureMeshCore({
      sourceId: this.sourceId,
      localPubKey: this.getLocalTelemetryNodeId(),
      event: data ?? {},
    });
    // Path links: the relay chain of every packet our radio heard becomes
    // undirected links (hop↔hop, last hop↔us, advertiser↔first hop). The ONE
    // hook for native packets (companion LogRxData and repeater RAW both land
    // here; adverts too, so `contact_advertised` is not hooked). Synchronous,
    // in-memory only; flushed in batches. Receive-only: sends nothing.
    recordMeshCorePathLinks(this.sourceId, data ?? {}, this.getLocalTelemetryNodeId());
    // Live packet traffic on the map (#4835), BEFORE the packet-log gate: it
    // works with the monitor off and stores nothing. A no-op while no map
    // watches this source.
    emitPacketFlight(this.sourceId, () => buildMeshCoreFlight({
      sourceId: this.sourceId,
      receiverPubKey: this.localNode?.publicKey?.toLowerCase() ?? null,
      event: data ?? {},
    }));
    try {
      if (!(await meshcorePacketLogService.isEnabled())) return;

      const now = Date.now();
      const pathHops: string[] = Array.isArray(data.path_hops) ? data.path_hops : [];
      const packet: DbMeshCorePacket = {
        sourceId: this.sourceId,
        timestamp: now,
        payloadType: data.payload_type,
        payloadTypeName: data.payload_type_string ?? null,
        routeType: typeof data.route_type === 'number' ? data.route_type : null,
        routeTypeName: data.route_type_string ?? null,
        pathLenRaw: typeof data.path_len_raw === 'number' ? data.path_len_raw : null,
        hopCount: typeof data.hop_count === 'number' ? data.hop_count : pathHops.length,
        pathHops: pathHops.length > 0 ? pathHops.join(',') : null,
        snr: typeof data.snr === 'number' ? data.snr : null,
        rssi: typeof data.rssi === 'number' ? data.rssi : null,
        payloadSize: typeof data.payload_size === 'number' ? data.payload_size : null,
        rawHex: data.raw_hex ?? null,
        createdAt: now,
      };

      await meshcorePacketLogService.logPacket(packet);
      dataEventEmitter.emitMeshCoreOtaPacket(packet, this.sourceId);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Failed to handle OTA packet:`, err);
    }
  }

  /**
   * Register an outgoing channel send as a candidate for self-echo correlation
   * (#3700). Prunes entries older than HEARD_WINDOW_MS so the map never grows
   * unbounded on a chatty channel.
   */
  private registerPendingChannelSend(
    messageId: string,
    channelIdx: number,
    text: string,
    extra?: { payloadHex: string; senderName: string } | { datagramHex: string },
  ): void {
    const now = Date.now();
    this.prunePendingChannelSends(now);
    this.pendingChannelSends.set(messageId, { channelIdx, sentAt: now, text, ...(extra ?? {}) });
  }

  /**
   * Ask CoreScope who heard this channel send (#7015). A channel packet is a pure
   * function of key, name, text and timestamp, so its hash is known without hearing
   * an echo. If the radio cut the text short the hash is wrong and finds nothing;
   * an echo then supplies the right one ({@link followEchoInCoreScope}). HTTP only.
   */
  private async followChannelSendInCoreScope(
    messageId: string,
    channelIdx: number,
    wire: { payloadHex: string } | { datagramHex: string } | { text: string; senderTimestamp: number },
    isResend: boolean,
  ): Promise<void> {
    try {
      if (!(await meshcoreCoreScopeService.getUrl(this.sourceId))) return;
      let payloadType = MeshCoreManager.PAYLOAD_TYPE_GRP_TXT;
      let payloadHex: string;
      if ('payloadHex' in wire) {
        payloadHex = wire.payloadHex;
      } else {
        const secret = await this.loadChannelSecret(channelIdx);
        if (!secret) return;
        if ('datagramHex' in wire) {
          payloadType = MeshCoreManager.PAYLOAD_TYPE_GRP_DATA;
          payloadHex = encodeGroupDataPayload(secret, MCO_ADVANCED_DATA_TYPE, Buffer.from(wire.datagramHex, 'hex'));
        } else {
          const name = this.localNode?.name;
          if (!name) return;
          payloadHex = encodeGroupTextPayload(secret, name, wire.text, wire.senderTimestamp);
        }
      }
      this.followInCoreScope(messageId, meshCorePayloadHash(payloadType, payloadHex), isResend);
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] CoreScope lookup not started: ${(err as Error).message}`);
    }
  }

  /** The same from a heard copy of our packet: the only way to learn a DM's hash. */
  private followEchoInCoreScope(messageId: string, rawHex: unknown): void {
    const hash = typeof rawHex === 'string' ? meshCorePacketHashOrUndefined(rawHex) : undefined;
    if (!hash || this.messages.some((m) => m.id === messageId && m.reactionEmoji)) return;
    this.followInCoreScope(messageId, hash, false);
  }

  private followInCoreScope(messageId: string, hash: string, restart: boolean): void {
    void meshcoreCoreScopeService.track({
      sourceId: this.sourceId,
      messageId,
      hash,
      restart,
      onReport: async (observerReport) => {
        if (!(await databaseService.meshcore.saveObserverReport(this.sourceId, messageId, observerReport))) return;
        const msg = this.messages.find((m) => m.id === messageId);
        if (msg) msg.observerReport = observerReport;
        dataEventEmitter.emitMeshCoreMessageUpdated({ id: messageId, observerReport }, this.sourceId);
      },
    });
  }

  /** Remember a raw send so the radio's copy of it can be dropped (#6282). */
  private registerOwnRawEcho(wireSecond: number, wireText: string, now: number = Date.now()): void {
    for (const [k, until] of this.ownRawEchoes) if (until <= now) this.ownRawEchoes.delete(k);
    this.ownRawEchoes.set(`${wireSecond}|${wireText}`, now + OWN_RAW_ECHO_TTL_MS);
  }

  /** True when this inbound channel frame is the radio's copy of our own raw send. */
  private isOwnRawEcho(senderTimestamp: unknown, wireText: string, now: number = Date.now()): boolean {
    if (this.ownRawEchoes.size === 0) return false;
    const sec = meshcoreWireSecond(senderTimestamp);
    if (sec === null) return false;
    const until = this.ownRawEchoes.get(`${sec}|${wireText}`);
    if (until === undefined) return false;
    if (until <= now) {
      this.ownRawEchoes.delete(`${sec}|${wireText}`);
      return false;
    }
    return true;
  }

  /** Drop pending channel sends (and stale attribution guards) older than the
   *  heard window. */
  private prunePendingChannelSends(now: number): void {
    for (const [id, entry] of this.pendingChannelSends) {
      if (now - entry.sentAt > MeshCoreManager.HEARD_WINDOW_MS) {
        this.pendingChannelSends.delete(id);
      }
    }
    for (const [key, heardAt] of this.attributedChannelEchoes) {
      if (now - heardAt > MeshCoreManager.HEARD_WINDOW_MS) {
        this.attributedChannelEchoes.delete(key);
      }
    }
  }

  /**
   * Register an outgoing DIRECT MESSAGE send as a candidate for self-echo
   * correlation (#6194). The DM analogue of {@link registerPendingChannelSend}.
   * Prunes entries older than HEARD_WINDOW_MS so the map never grows unbounded.
   */
  private registerPendingDmSend(messageId: string, toPublicKey: string, senderTimestamp: number, text?: string): void {
    const now = Date.now();
    this.prunePendingDmSends(now);
    const contact = this.contacts.get(toPublicKey) ?? this.contacts.get(toPublicKey.toLowerCase());
    const sentPath = parsePathHops(contact?.outPath);
    this.pendingDmSends.set(messageId, { toPublicKey, sentAt: now, senderTimestamp, text, sentPath });
  }

  /** Drop pending DM sends (and stale DM attribution guards) older than the
   *  heard window. */
  private prunePendingDmSends(now: number): void {
    for (const [id, entry] of this.pendingDmSends) {
      if (now - entry.sentAt > MeshCoreManager.HEARD_WINDOW_MS) {
        this.pendingDmSends.delete(id);
      }
    }
    for (const [key, heardAt] of this.attributedDmEchoes) {
      if (now - heardAt > MeshCoreManager.HEARD_WINDOW_MS) {
        this.attributedDmEchoes.delete(key);
      }
    }
  }

  /**
   * The first byte of a MeshCore public key as a 2-char lowercase hex string,
   * or null for a non-hex key (e.g. a `channel-N` pseudo-key or a missing one).
   * This is the 1-byte hash a DM packet carries as its `destHash` / `srcHash`
   * prefix (#6194).
   */
  private static firstKeyByte(key: string | null | undefined): string | null {
    if (!key || key.length < 2) return null;
    const b = key.slice(0, 2).toLowerCase();
    return /^[0-9a-f]{2}$/.test(b) ? b : null;
  }

  /**
   * Load the 16-byte AES-128 secret for a MeshCore channel slot from the
   * channels repository (base64 `psk`). Returns null when the channel is
   * unknown, has no PSK, or the PSK is not a valid 16-byte key. Never throws —
   * a DB hiccup must not break the packet pipeline.
   */
  private async loadChannelSecret(channelIdx: number): Promise<Uint8Array | null> {
    try {
      const channel = await databaseService.channels.getChannelById(channelIdx, this.sourceId);
      if (!channel?.psk) return null;
      const buf = Buffer.from(channel.psk, 'base64');
      if (buf.length !== MESHCORE_SECRET_BYTES) return null;
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  }

  /**
   * Rebuild {@link channelSecrets} from this source's `channels` rows (#5357).
   * Never throws; on failure the previous cache stays in place.
   */
  private async refreshChannelSecrets(): Promise<void> {
    try {
      const rows = await databaseService.channels.getAllChannels(this.sourceId);
      const next = new Map<number, Uint8Array>();
      for (const row of rows) {
        if (!row.psk) continue;
        const buf = Buffer.from(row.psk, 'base64');
        if (buf.length === MESHCORE_SECRET_BYTES) next.set(row.id, new Uint8Array(buf));
      }
      this.channelSecrets = next;
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] refreshChannelSecrets failed: ${(err as Error).message}`);
    }
  }

  /**
   * Synchronous channel-secret lookup handed to the native backend (#5357).
   * Slot 0 falls back to the well-known Public secret: the firmware seeds slot 0
   * with it but reports the slot like an empty one, so no PSK is stored for it.
   * A wrong secret only means the frame fails to verify — never a false match.
   */
  private resolveChannelSecret(channelIdx: number): Uint8Array | null {
    // Mid-reorder (#5379) the slot may hold a different channel than the
    // cache says; use what we last wrote there.
    const live = this.channelReorder?.believed[channelIdx];
    if (live && live !== UNKNOWN_SLOT) return new Uint8Array(Buffer.from(live.secretHex, 'hex'));
    return this.channelSecrets.get(channelIdx) ?? (channelIdx === 0 ? MESHCORE_PUBLIC_CHANNEL_SECRET : null);
  }

  /**
   * Best-effort channel "heard repeaters" correlation (#3700).
   *
   * When a nearby repeater re-floods one of OUR channel messages, our device
   * hears it as an inbound GRP_TXT OTA packet whose relay-hash chain
   * (`path_hops`) names the repeaters that carried it. We PROVE the echo is ours
   * (#3979): we hold the channel PSK, so we decrypt the echoed payload and
   * require the recovered plaintext to be exactly `"<ourNodeName>: <textWeSent>"`
   * for one of our pending channel sends. This rejects both unrelated
   * third-party chatter on the same channel and cross-attribution between two of
   * our own near-simultaneous sends. Each relay hash is resolved to a known
   * contact name when possible (raw hash otherwise), the max SNR is tracked per
   * repeater, and the merged heard-by set is broadcast. Each received copy is
   * attributed at most once, keyed by payload + relay path (#3979, #6000), so
   * copies relayed by different repeaters each add their repeaters.
   *
   * Failures are swallowed — correlation must never break the packet pipeline.
   */
  private async correlateChannelEcho(data: any): Promise<void> {
    try {
      const now = Date.now();
      this.prunePendingChannelSends(now);

      // Hot-path early-outs: only GRP_TXT frames (or GRP_DATA, for a picture
      // sent as group data, #6698) with at least one pending channel send can
      // ever match — skip the decrypt attempt otherwise.
      if (
        !data
        || (data.payload_type !== MeshCoreManager.PAYLOAD_TYPE_GRP_TXT
          && data.payload_type !== MeshCoreManager.PAYLOAD_TYPE_GRP_DATA)
      ) return;
      if (this.pendingChannelSends.size === 0) return;

      // Pre-load the channel secret for every distinct pending channel so the
      // pure matcher can stay synchronous (no DB in the unit-testable core).
      const secretByChannel = new Map<number, Uint8Array | null>();
      for (const [, entry] of this.pendingChannelSends) {
        if (!secretByChannel.has(entry.channelIdx)) {
          secretByChannel.set(entry.channelIdx, await this.loadChannelSecret(entry.channelIdx));
        }
      }

      const match = MeshCoreManager.findEchoMatch(
        data,
        this.pendingChannelSends,
        now,
        MeshCoreManager.HEARD_WINDOW_MS,
        {
          selfName: this.localNode?.name ?? null,
          resolveChannelSecret: (idx) => secretByChannel.get(idx) ?? null,
        },
      );
      if (!match) return;

      // Attribute each received copy (payload + relay path) at most once
      // (#3979, #6000). Set synchronously, before any await, so a duplicate
      // copy arriving mid-write is still dropped.
      if (this.attributedChannelEchoes.has(match.echoKey)) return;
      this.attributedChannelEchoes.set(match.echoKey, now);
      this.followEchoInCoreScope(match.messageId, data.raw_hex);

      const snr = typeof data.snr === 'number' ? data.snr : null;
      const run = this.channelEchoAttributionQueue.then(() => this.attributeChannelEcho(match, snr, now));
      this.channelEchoAttributionQueue = run.catch(() => undefined);
      await run;
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] correlateChannelEcho failed: ${(err as Error).message}`);
    }
  }

  /**
   * Best-effort DM "heard repeaters" correlation (#6194) — the direct-message
   * analogue of {@link correlateChannelEcho}.
   *
   * When a nearby repeater re-floods one of OUR direct messages, our device
   * hears it as an inbound TXT_MSG (0x02) OTA packet whose relay-hash chain
   * (`path_hops`) names the repeaters that carried it. A DM body is PKI-encrypted
   * and we hold no shared key, so unlike the channel path we can NOT decrypt and
   * exact-match the plaintext. Instead we match on the packet's plaintext 1-byte
   * `src_hash` / `dest_hash` prefixes: our own re-flooded DM carries
   * `src_hash == first byte of OUR public key` and
   * `dest_hash == first byte of the RECIPIENT's public key`. Because those are
   * only 1 byte, two of our pending DMs to recipients that share a first byte are
   * indistinguishable — so {@link findDmEchoMatch} attributes ONLY when exactly
   * one pending send matches and skips on any ambiguity (a wrong attribution is
   * worse than none). Each received copy is attributed at most once, keyed by the
   * encrypted payload + relay path. Reuses {@link attributeChannelEcho} (kind-
   * agnostic) and the same serialisation queue as the channel path.
   *
   * This sends NO packets: it only observes re-flooded copies we already receive,
   * so it has zero mesh/airtime impact. Failures are swallowed — correlation must
   * never break the packet pipeline.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6194 raw bridge OTA event, same shape as correlateChannelEcho
  private async correlateDmEcho(data: any): Promise<void> {
    try {
      const now = Date.now();
      this.prunePendingDmSends(now);

      // Hot-path early-outs: only TXT_MSG frames with at least one pending DM
      // send can ever match.
      if (!data || data.payload_type !== MeshCoreManager.PAYLOAD_TYPE_TXT_MSG) return;
      if (this.pendingDmSends.size === 0) return;

      // #6195: build the per-peer DM decrypter ONLY when our own device key is
      // cached for this connection. With no stored key this stays undefined and
      // findDmEchoMatch behaves exactly like the #6194 heuristic.
      const selfPrivHex = this.selfPkiPrivateKeyHex;
      const decryptDm = selfPrivHex
        ? (enc: string, peerPub: string) => {
            const secret = deriveMeshCoreDmSecret(selfPrivHex, peerPub);
            return secret ? tryDecodeDmTextPayload(enc, secret) : null;
          }
        : undefined;

      const match = MeshCoreManager.findDmEchoMatch(
        data,
        this.pendingDmSends,
        now,
        MeshCoreManager.HEARD_WINDOW_MS,
        { selfPublicKey: this.localNode?.publicKey ?? null, decryptDm },
      );
      if (!match) return;

      // Attribute each received copy (payload + relay path) at most once. Set
      // synchronously, before any await, so a duplicate copy arriving mid-write
      // is still dropped.
      if (this.attributedDmEchoes.has(match.echoKey)) return;
      this.attributedDmEchoes.set(match.echoKey, now);
      this.followEchoInCoreScope(match.messageId, data.raw_hex);

      const snr = typeof data.snr === 'number' ? data.snr : null;
      // Reuse the channel attribution queue: a DM echo and a channel echo never
      // share a messageId, and sharing the queue keeps all `recordHeardRepeater`
      // read-then-insert writes serialised on the one (sourceId, messageId,
      // repeaterHash) index without a second racing queue.
      const run = this.channelEchoAttributionQueue.then(() => this.attributeChannelEcho(match, snr, now));
      this.channelEchoAttributionQueue = run.catch(() => undefined);
      await run;
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] correlateDmEcho failed: ${(err as Error).message}`);
    }
  }

  /**
   * Record one matched echo copy's repeaters and broadcast the merged heard-by
   * set. Runs on {@link channelEchoAttributionQueue}, one copy at a time.
   *
   * The copy's SNR/RSSI describes only the LAST hop, the repeater we heard
   * directly (#6000). Earlier hops are recorded as heard with no SNR;
   * `recordHeardRepeater` keeps the max non-null SNR, so a null never wipes a
   * value another copy measured.
   */
  private async attributeChannelEcho(
    match: { messageId: string; pathHops: string[]; lastHop: string },
    snr: number | null,
    now: number,
  ): Promise<void> {
    const heardBy: Array<{ hash: string; name?: string | null; snr?: number | null; hops?: number | null }> = [];

    // A repeater's index in the relay chain is its hop count from the sender
    // (path [A,B]: A=0, B=1). The repository keeps the minimum across copies.
    for (const [hops, hash] of match.pathHops.entries()) {
      const name = this.nameForRelayHash(hash);
      const merged = await databaseService.meshcore.recordHeardRepeater({
        sourceId: this.sourceId,
        messageId: match.messageId,
        repeaterHash: hash,
        repeaterName: name,
        snr: hash === match.lastHop ? snr : null,
        hops,
        heardAt: now,
      });
      heardBy.push({ hash: merged.repeaterHash, name: merged.repeaterName, snr: merged.snr, hops: merged.hops ?? null });
    }

    if (heardBy.length === 0) return;

    // Broadcast the current full heard-by set (read back so concurrent
    // echoes for the same message stay consistent).
    const all = await databaseService.meshcore.getHeardRepeatersForMessage(
      match.messageId,
      this.sourceId,
    );
    const fullHeardBy = all.map((r) => ({ hash: r.repeaterHash, name: r.repeaterName, snr: r.snr, hops: r.hops ?? null }));
    // This relay count is surfaced to MeshMonitor's own UI only. It is NOT
    // forwarded to a Virtual Node companion, by protocol necessity (#3871):
    // a channel send is an unacked fire-and-forget flood, so the companion
    // already got `Ok(0)` and closed the send; the count is a MeshMonitor-
    // derived metric that accrues asynchronously (here, up to HEARD_WINDOW_MS
    // later) and the companion protocol has no push frame or message handle to
    // annotate an already-sent channel message with it. The DM ack path
    // (SendConfirmed 0x82) IS bridged because DMs have real delivery semantics.
    dataEventEmitter.emitMeshCoreChannelHeard({ id: match.messageId, heardBy: fullHeardBy }, this.sourceId);

    // Mirror heardBy into the in-memory pool so getRecentMessages() returns
    // correct data after subsequent fetchMessages() calls (#3813).
    const msgIdx = this.messages.findIndex(m => m.id === match.messageId);
    if (msgIdx !== -1) {
      this.messages[msgIdx] = { ...this.messages[msgIdx], heardBy: fullHeardBy };
    }

    logger.debug(
      `[MeshCore:${this.sourceId}] Channel echo: msg=${match.messageId} +${heardBy.length} repeater(s), total=${fullHeardBy.length}`,
    );
  }

  /**
   * Decide whether an inbound OTA packet is a self-echo of a pending channel
   * send (#3700, #3979). Pure (no I/O) so it can be unit-tested directly against
   * real encrypted fixtures. Returns the matched message id, the de-duplicated
   * relay-hash chain, the last hop of the raw chain (`lastHop`, the repeater we
   * heard directly), and the identity of this received copy (`echoKey` =
   * payload + full relay path, #6000), or null.
   *
   * A match requires ALL of:
   *  - `payload_type === GRP_TXT`, or `GRP_DATA` (0x06) for a picture sent as
   *    group data (#6698), whose decrypted data must equal the sent datagram;
   *  - a non-empty `path_hops` relay chain (a direct/zero-hop packet names no
   *    repeaters). Do not relax this to "credit our own transmission" (#5682):
   *    the companion never hands our own frame back. `LogRxData` fires on
   *    receive only and the firmware's `logTx` hook is not wired to the host,
   *    so a zero-hop frame carrying our name and text is another radio using
   *    our name. The UI's "Sent to radio" mark rests on the send command's
   *    `Ok` instead (`getMeshCoreChannelSendState`);
   *  - a known local node name (`selfName`) — needed to confirm self-origin;
   *  - a decodable `raw_hex`; and
   *  - a pending channel send, WITHIN the window, whose channel secret both
   *    MAC-verifies and AES-decrypts the echoed payload to exactly
   *    `"<selfName>: <that send's text>"`.
   *
   * When several pending sends satisfy the exact match (identical text on the
   * same channel), the OLDEST is chosen for deterministic attribution — never
   * "most recent". A third-party message (whose decrypted sender name differs)
   * or a re-flood of a different channel simply never matches.
   */
  static findEchoMatch(
    data: any,
    pendingChannelSends: Map<string, PendingChannelSend>,
    now: number,
    windowMs: number,
    opts: {
      selfName: string | null;
      resolveChannelSecret: (channelIdx: number) => Uint8Array | null;
    },
  ): { messageId: string; channelIdx: number; pathHops: string[]; lastHop: string; echoKey: string } | null {
    const isGroupData = data?.payload_type === MeshCoreManager.PAYLOAD_TYPE_GRP_DATA;
    if (!data || (data.payload_type !== MeshCoreManager.PAYLOAD_TYPE_GRP_TXT && !isGroupData)) return null;

    const rawHops: unknown = data.path_hops;
    if (!Array.isArray(rawHops) || rawHops.length === 0) return null;
    // De-dup while preserving order; normalise to lowercase hex strings.
    // `fullPath` keeps every hop in order: it names this physical copy in
    // `echoKey`, and its last entry is the repeater we heard directly.
    const seen = new Set<string>();
    const pathHops: string[] = [];
    const fullPath: string[] = [];
    for (const h of rawHops) {
      if (typeof h !== 'string' || h.length === 0) continue;
      const hash = h.toLowerCase();
      fullPath.push(hash);
      if (seen.has(hash)) continue;
      seen.add(hash);
      pathHops.push(hash);
    }
    if (pathHops.length === 0) return null;

    // Without our own node name we can't confirm self-origin — bail rather than
    // risk crediting a third-party message. (A raw override send carries its own
    // name, so it needs no node name; see the per-entry check below.)
    const selfName = opts.selfName;

    // Recover the GRP_TXT payload (`[channel_hash:1][MAC:2][ciphertext]`) from
    // the raw OTA frame; `path_hops` above already gives the relay chain.
    const decoded = decodeMeshCorePacket(typeof data.raw_hex === 'string' ? data.raw_hex : null);
    const payloadHex = decoded?.payload?.hex;
    if (!payloadHex) return null;

    // Try each in-window pending send OLDEST-first so attribution is
    // deterministic (never "most recent").
    const candidates = Array.from(pendingChannelSends.entries())
      .filter(([, entry]) => now - entry.sentAt <= windowMs)
      .sort((a, b) => a[1].sentAt - b[1].sentAt);

    for (const [messageId, entry] of candidates) {
      // A picture sent as group data echoes as GRP_DATA, everything else as
      // GRP_TXT (#6698); never try one kind against the other.
      if (!!entry.datagramHex !== isGroupData) continue;
      if (entry.datagramHex) {
        // Group data carries no sender prefix or timestamp: the decrypted data
        // must be exactly the datagram we sent (its envelope names us).
        const secret = opts.resolveChannelSecret(entry.channelIdx);
        if (!secret) continue;
        const opened = tryDecodeGroupDataPayload(payloadHex, secret);
        if (!opened || opened.dataType !== MCO_ADVANCED_DATA_TYPE) continue;
        if (Buffer.from(opened.data).toString('hex') !== entry.datagramHex.toLowerCase()) continue;
      } else if (entry.payloadHex) {
        // Raw override send (#6282): we know the exact payload, so compare it.
        if (entry.payloadHex.toLowerCase() !== payloadHex.toLowerCase()) continue;
      } else {
        if (!selfName) continue;
        const secret = opts.resolveChannelSecret(entry.channelIdx);
        if (!secret) continue;
        const plaintext = tryDecodeGroupTextPayload(payloadHex, secret);
        if (!plaintext) continue;
        // Self-origin + exact-text check in one comparison: MeshCore prefixes the
        // sender name, so our own echo decrypts to `"<selfName>: <text>"`.
        if (plaintext.body !== `${selfName}: ${entry.text}`) continue;
      }
      return {
        messageId,
        channelIdx: entry.channelIdx,
        pathHops,
        lastHop: fullPath[fullPath.length - 1],
        echoKey: channelEchoKey(payloadHex, fullPath),
      };
    }
    return null;
  }

  /**
   * Decide whether an inbound OTA packet is a self-echo of a pending DM send
   * (#6194). Pure (no I/O) so it can be unit-tested directly. Returns the matched
   * message id, the de-duplicated relay-hash chain, the last hop of the raw chain
   * (`lastHop`, the repeater we heard directly), and the identity of this
   * received copy (`echoKey` = encrypted payload + full relay path), or null.
   *
   * A match requires ALL of:
   *  - `payload_type === TXT_MSG` (0x02);
   *  - on a flood, a non-empty `path_hops` relay chain (a zero-hop packet
   *    names no repeaters, so there is nothing to credit);
   *  - a known local public key whose first byte equals the echo's `src_hash`
   *    (proves WE sent it);
   *  - a decodable `raw_hex` that yields the plaintext `dest_hash` / `src_hash`
   *    prefixes and the encrypted body; and
   *  - EXACTLY ONE pending DM send, within the window, whose recipient public
   *    key's first byte equals the echo's `dest_hash`.
   *
   * Route type decides who gets the credit (#6962). A flood relay APPENDS its
   * hash, so `path_hops` names the repeaters that relayed. A direct relay
   * REMOVES its own hash, so `path_hops` names the ones that have NOT relayed
   * yet: the credit goes to the leading hops of `sentPath` that are gone.
   *
   * CRITICAL — skip on ambiguity: the hashes are only 1 byte, so two pending DMs
   * addressed to recipients that share a first byte collide. We CANNOT decrypt
   * the body to disambiguate (no shared key), so when more than one pending send
   * matches we attribute to NONE of them: a wrong attribution (crediting the
   * heard-by of message A to message B) is worse than simply not showing it.
   */
  static findDmEchoMatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6194 raw bridge OTA event, same shape as findEchoMatch
    data: any,
    pendingDmSends: Map<string, PendingDmSend>,
    now: number,
    windowMs: number,
    opts: {
      selfPublicKey: string | null;
      /**
       * #6195: decrypt an echoed DM's encrypted payload against a peer's public
       * key, returning the recovered `{ timestamp, text }` or null. Supplied
       * ONLY when the source's own device key is stored (Companion + capture
       * succeeded). When present it breaks a 1-byte-prefix tie by confirming
       * which pending send the echo actually was; when absent behaviour is
       * IDENTICAL to the #6194 heuristic (skip on any ambiguity).
       */
      decryptDm?: (encryptedHex: string, peerPublicKey: string) => { timestamp: number; text: string } | null;
    },
  ): { messageId: string; pathHops: string[]; lastHop: string; echoKey: string } | null {
    if (!data || data.payload_type !== MeshCoreManager.PAYLOAD_TYPE_TXT_MSG) return null;

    const rawHops: unknown = data.path_hops;
    const isDirect = data.route_type === MESHCORE_ROUTE_DIRECT || data.route_type === MESHCORE_ROUTE_TRANSPORT_DIRECT;
    // An empty direct path is a real echo: the last repeater on the route has
    // removed its own hash.
    if (!Array.isArray(rawHops) || (rawHops.length === 0 && !isDirect)) return null;
    // De-dup while preserving order; normalise to lowercase hex. `fullPath` keeps
    // every hop in order: it names this physical copy in `echoKey`, and its last
    // entry is the repeater we heard directly.
    const seen = new Set<string>();
    const pathHops: string[] = [];
    const fullPath: string[] = [];
    for (const h of rawHops) {
      if (typeof h !== 'string' || h.length === 0) continue;
      const hash = h.toLowerCase();
      fullPath.push(hash);
      if (seen.has(hash)) continue;
      seen.add(hash);
      pathHops.push(hash);
    }
    if (pathHops.length === 0 && !isDirect) return null;

    // Without our own public key we can't confirm self-origin — bail.
    const selfPrefix = MeshCoreManager.firstKeyByte(opts.selfPublicKey);
    if (!selfPrefix) return null;

    // Recover the TXT_MSG plaintext prefix (`[dest_hash:1][src_hash:1][cipher]`)
    // from the raw OTA frame; `path_hops` above already gives the relay chain.
    const decoded = decodeMeshCorePacket(typeof data.raw_hex === 'string' ? data.raw_hex : null);
    const msg = decoded?.payload?.message;
    if (!msg) return null;
    const destHash = typeof msg.destHash === 'string' ? msg.destHash.toLowerCase() : null;
    const srcHash = typeof msg.srcHash === 'string' ? msg.srcHash.toLowerCase() : null;
    const encryptedHex = typeof msg.encryptedHex === 'string' ? msg.encryptedHex.toLowerCase() : null;
    if (!destHash || !srcHash || !encryptedHex) return null;

    // Our own re-flooded DM has src_hash == first byte of OUR public key. Reject
    // anything else outright (it was not sent by us).
    if (srcHash !== selfPrefix) return null;

    // In-window pending DM sends whose recipient's first byte matches dest_hash.
    const candidates = Array.from(pendingDmSends.entries())
      .filter(([, e]) => now - e.sentAt <= windowMs)
      .filter(([, e]) => MeshCoreManager.firstKeyByte(e.toPublicKey) === destHash);

    const build = ([messageId, entry]: [string, PendingDmSend]) => {
      const relayed = isDirect ? relayedDirectHops(entry.sentPath ?? [], fullPath) : fullPath;
      if (relayed.length === 0) return null;
      return {
        messageId,
        pathHops: isDirect ? [...new Set(relayed)] : pathHops,
        lastHop: relayed[relayed.length - 1],
        echoKey: channelEchoKey(encryptedHex, fullPath),
      };
    };

    // Exactly one candidate: the #6194 heuristic match — unchanged.
    if (candidates.length === 1) return build(candidates[0]);

    // #6195: more than one pending send collides on the 1-byte dest prefix.
    // When we hold the device key, decrypt the echo against each candidate's
    // recipient and keep the one(s) whose recovered text/timestamp match what
    // we sent. The per-peer MAC verify inside decryptDm is itself the
    // disambiguator — a wrong peer's secret fails to decode at all.
    if (candidates.length > 1 && opts.decryptDm) {
      const confirmed = candidates.filter(([, e]) => {
        const dec = opts.decryptDm!(encryptedHex, e.toPublicKey);
        if (!dec) return false;
        if (typeof e.text === 'string' && dec.text === e.text) return true;
        if (e.senderTimestamp > 0 && dec.timestamp === e.senderTimestamp) return true;
        return false;
      });
      // Only a unique confirmed match is safe; anything else stays ambiguous.
      if (confirmed.length === 1) return build(confirmed[0]);
      return null;
    }

    // No decrypt available (no stored key) or zero candidates: skip on ambiguity
    // exactly as #6194 does — a wrong attribution is worse than none.
    return null;
  }

  /**
   * Mirror an in-memory MeshCoreContact to the `meshcore_nodes` SQL table.
   *
   * Without this the table only ever sees stub rows from
   * `setNodeTelemetryConfig` (publicKey + telemetry flags, advType=null),
   * so the remote-telemetry scheduler can't tell a Repeater from a
   * Companion and routes every target through the LPP-only path —
   * skipping the SendStatusReq + guest-login paths added in #3094. The
   * mirror keeps the table accurate enough for any per-source consumer
   * (scheduler, REST endpoints, future cross-source views) to read the
   * contact's actual device type.
   *
   * Failures are logged but never thrown — a transient DB error on a
   * single advert should not break the contact-event pipeline.
   */
  private async persistContact(contact: MeshCoreContact): Promise<void> {
    try {
      // Don't resurrect a just-removed contact (#3878). persistContact is called
      // from many event handlers (bulk sync, advert pushes, path updates), so
      // guarding here — not only in refreshContacts — closes every re-insert path.
      // The `this.contacts.delete` here is a deliberate belt-and-braces cleanup,
      // not just a DB guard: a caller can race a stale in-memory entry back in
      // between removal and this persist (e.g. a debounced refreshContacts()
      // queued just before the tombstone was set), so we scrub the map too
      // rather than only skipping the DB write.
      if (this.isContactTombstoned(contact.publicKey)) {
        this.contacts.delete(contact.publicKey);
        return;
      }
      // Drop bogus positions before they land in the node row: "Null Island"
      // (0,0) GPS defaults (issue #3763) AND out-of-range junk that MeshCore
      // adverts sometimes carry — e.g. latitude 1853.45, longitude -1598.75 —
      // which would otherwise blow the map's auto-fit bounds out to nothing.
      const bogusPosition = isBogusPosition(contact.latitude, contact.longitude);
      const hasContactPosition = !bogusPosition
        && typeof contact.latitude === 'number'
        && typeof contact.longitude === 'number';
      await databaseService.meshcore.upsertNode(
        {
          publicKey: contact.publicKey,
          // `||` not `??` so an empty advName falls back to name rather than
          // persisting "" into the node row (#3756).
          name: contact.advName || contact.name || null,
          advType: contact.advType ?? null,
          latitude: bogusPosition ? null : (contact.latitude ?? null),
          longitude: bogusPosition ? null : (contact.longitude ?? null),
          // Tag this as the static/advert-cached position (#3908) so
          // upsertNode won't let it clobber an established telemetry GNSS
          // fix. Only tagged when we're actually writing a real coordinate —
          // otherwise omitted so the merge preserves whatever is stored.
          positionSource: hasContactPosition ? 'contact' : undefined,
          // #5578: undefined (unknown) leaves the stored flag alone; `false`
          // is written and the stored coordinates are kept.
          lastAdvertHadPosition: contact.lastAdvertHadPosition,
          rssi: contact.rssi ?? null,
          snr: contact.snr ?? null,
          lastHeard: contact.lastSeen ?? null,
          outPath: contact.outPath ?? null,
          pathLen: contact.pathLen ?? null,
        },
        this.sourceId,
      );
      // #6803: a repeater / room server update can start, grow or end a
      // path-hash collision. Debounced per source; a DB read, no RF.
      if (contact.advType == null || contact.advType === 2 || contact.advType === 3) {
        schedulePathHashCollisionCheck(this.sourceId);
      }
    } catch (err) {
      logger.warn(
        `[MeshCore:${this.sourceId}] persistContact(${contact.publicKey.substring(0, 16)}…) failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Fire a "new node discovered" notification for a newly seen MeshCore
   * contact (callers gate on the contact being genuinely new). No-ops when we
   * have no usable display name yet — the name normally arrives with the
   * advert, so this is rare — or when we've already notified for this public
   * key this session. MeshCore has no Meshtastic-style short name / hardware
   * model / hop count, so the payload carries the display name plus a
   * device-type label (Companion / Repeater / Room Server).
   *
   * Failures are logged but never thrown so the contact-event pipeline keeps
   * running even if notification delivery hiccups.
   */
  private async notifyNewNodeDiscovered(contact: MeshCoreContact): Promise<void> {
    // Auto Welcome (#6224): the genuinely-new-and-named event greets the node.
    // Fire-and-forget: a welcome failure must not break the discovery pipeline.
    // Only this Companion path welcomes; a Repeater sends nothing (#6306).
    await this.alertNewNode(contact, { onClaimed: () => void this.checkAutoWelcome(contact) });
  }

  /**
   * The alert half of {@link notifyNewNodeDiscovered}: dedup, the nameless-key
   * deferral, and the notification. It sends NOTHING over the air, which is why
   * the Repeater path (#6306) calls it directly and never Auto Welcome.
   *
   * `onClaimed` runs once the key is accepted (named, not yet alerted), before
   * the notification is built. Failures are logged, never thrown.
   */
  private async alertNewNode(
    contact: MeshCoreContact,
    opts: { suppressedCount?: number; onClaimed?: () => void } = {},
  ): Promise<void> {
    await alertMeshCoreNewNode(this.newNodeAlerts, this.sourceId, contact, opts);
  }

  /**
   * Remember the hash of a received ADVERT frame, keyed by its sender's public
   * key (#5534). The firmware logs the raw frame (LogRxData) before it pushes
   * the advert/contact event, so the advert handler can claim it.
   */
  private recordRecentAdvertHash(rawHex: unknown): void {
    if (typeof rawHex !== 'string' || rawHex === '') return;
    const hash = meshCorePacketHashOrUndefined(rawHex);
    if (!hash) return;
    const decoded = decodeMeshCorePacket(rawHex);
    const advert = decoded?.payload.advert;
    if (!advert?.publicKey) return;
    // #5595: hop count of THIS frame. path_len packs the hash width in its top
    // 2 bits, so read it through the shared decoder, never as a plain number.
    // The 0xFF sentinel and the reserved 4-byte width decode to "unknown".
    const hops = decodeOutPathLen(decoded?.path.rawLen)?.hopCount;
    const now = Date.now();
    for (const [key, entry] of this.recentAdvertHashes) {
      if (now - entry.at > MeshCoreManager.ADVERT_HASH_TTL_MS) this.recentAdvertHashes.delete(key);
    }
    const key = advert.publicKey.toLowerCase();
    this.recentAdvertHashes.delete(key); // re-insert so Map order stays oldest-first
    this.recentAdvertHashes.set(key, {
      hash, at: now, hadPosition: advertHasPosition(advert.latitude, advert.longitude), hops,
      // #6273: the sender's own time, for the passive clock sample.
      senderSec: Number(advert.timestamp),
      // #6512: only compared against the stored name to decide on a device
      // re-read. Never written to the contact: this copy is unverified.
      name: sanitizeMeshCoreName(advert.name) || undefined,
    });
    while (this.recentAdvertHashes.size > MeshCoreManager.ADVERT_HASH_MAX_ENTRIES) {
      const oldest = this.recentAdvertHashes.keys().next().value;
      if (oldest === undefined) break;
      this.recentAdvertHashes.delete(oldest);
    }
  }

  /**
   * #6273: record one passive clock sample from a trusted advert. Skips this
   * source's own key (the poller reads the attached device's clock instead).
   * Sends nothing.
   */
  private async sampleAdvertClock(publicKey: string, senderSec: number, receivedAtMs: number): Promise<void> {
    const key = publicKey.toLowerCase();
    const own = [this.repeaterPublicKey, this.localNode?.publicKey]
      .filter((k): k is string => typeof k === 'string' && k !== '')
      .map((k) => k.toLowerCase());
    if (own.includes(key)) return;
    if (!(senderSec > 0)) return;
    const offsetSeconds = Math.floor(receivedAtMs / 1000) - senderSec;
    await detectClockOffset(databaseService.telemetry, key, offsetSeconds, 'advert', senderSec, this.sourceId, receivedAtMs);
  }

  /**
   * Claim (and forget) the recent raw advert for `publicKey`, if still fresh:
   * its hash (#5534), whether it carried a position (#5578) and how many
   * relays it crossed (#5595).
   */
  private takeRecentAdvert(publicKey: string): { hash: string; hadPosition: boolean; hops: number | undefined; senderSec: number; at: number; name: string | undefined } | undefined {
    const key = publicKey.toLowerCase();
    const entry = this.recentAdvertHashes.get(key);
    if (!entry) return undefined;
    this.recentAdvertHashes.delete(key);
    if (Date.now() - entry.at > MeshCoreManager.ADVERT_HASH_TTL_MS) return undefined;
    return { hash: entry.hash, hadPosition: entry.hadPosition, hops: entry.hops, senderSec: entry.senderSec, at: entry.at, name: entry.name };
  }

  /**
   * A contact heard live with no row on this source → trigger.nodeDiscovered
   * (#5534). Skipped until the connect-time contact sync is done, so a device
   * sync never fires it. A nameless contact waits for its name (the follow-up
   * get_contacts re-read or a named advert), then fires with the first
   * advert's hash.
   */
  private noteNodeDiscovered(contact: MeshCoreContact, origin: MeshCoreAdvertOrigin | undefined): void {
    if (!this.nodeTriggersReady) return;
    const name = contact.advName || contact.name;
    if (!name) {
      if (!this.pendingDiscoveryTriggers.has(contact.publicKey)) {
        this.pendingDiscoveryTriggers.set(contact.publicKey, origin ?? {});
      }
      return;
    }
    this.pendingDiscoveryTriggers.delete(contact.publicKey);
    dataEventEmitter.emitNodeDiscovered(
      { nodeNum: null, publicKey: contact.publicKey, name, ...meshCoreNodeTriggerPayload(contact, origin) },
      this.sourceId,
    );
  }

  /**
   * A live update to a known contact (#5534). Fires trigger.nodeUpdated only
   * when name, position, node type or path changed. A contact still waiting
   * on its discovery fires nodeDiscovered instead once it has a name — never
   * both.
   */
  private noteNodeTriggerChange(
    before: MeshCoreContact | undefined,
    after: MeshCoreContact,
    origin: MeshCoreAdvertOrigin | undefined,
  ): void {
    if (!this.nodeTriggersReady) return;
    const name = after.advName || after.name || undefined;
    if (this.pendingDiscoveryTriggers.has(after.publicKey)) {
      if (name) {
        // The first advert's frame wins when we saw one; its hash and hop
        // count travel together so they never describe two different frames.
        const first = this.pendingDiscoveryTriggers.get(after.publicKey);
        this.pendingDiscoveryTriggers.delete(after.publicKey);
        dataEventEmitter.emitNodeDiscovered(
          {
            nodeNum: null,
            publicKey: after.publicKey,
            name,
            ...meshCoreNodeTriggerPayload(after, first?.packetHash ? first : origin),
          },
          this.sourceId,
        );
      }
      return;
    }
    const changed = meshCoreTriggerChanges(before, after);
    if (changed.length === 0) return;
    dataEventEmitter.emitMeshCoreNodeChanged(
      { publicKey: after.publicKey, name, changed, ...meshCoreNodeTriggerPayload(after, origin) },
      this.sourceId,
    );
  }

  /**
   * Fire the deferred "new node" notification for every pending key whose
   * contact now has a display name (#5340). Keys still nameless stay pending;
   * keys whose contact vanished (e.g. removed) are dropped.
   */
  private flushPendingNewNodeNotifications(): void {
    // The connect-time contact sync holds new-node alerts (and so Auto
    // Welcome); keys stay parked until a later refresh resolves them.
    if (this.newNodeNotifySuppressed) return;
    for (const publicKey of this.newNodeAlerts.pending.keys()) {
      const contact = this.contacts.get(publicKey);
      if (!contact) {
        this.newNodeAlerts.pending.delete(publicKey);
        continue;
      }
      if (contact.advName || contact.name) {
        void this.notifyNewNodeDiscovered(contact);
      }
    }
  }

  /** Generate a synthetic public key identifier for channel messages */
  private static channelPublicKey(channelIdx: number): string {
    return `channel-${channelIdx}`;
  }

  // ============ Channel CRUD ============

  /**
   * Read the channel list from the device. Channels are returned in the order
   * the firmware reports them (typically ascending channelIdx). Companion mode
   * only — Repeater firmware doesn't expose a channel API over the CLI.
   */
  async listChannels(): Promise<MeshCoreChannel[]> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      return [];
    }
    const response = await this.sendBridgeCommand('get_channels', {});
    if (!response.success) {
      throw new Error(response.error || 'get_channels failed');
    }
    const list: Array<{ channel_idx: number; name: string; secret_hex: string }> =
      Array.isArray(response.data) ? response.data : [];
    return list.map((row) => ({
      channelIdx: row.channel_idx,
      name: row.name ?? '',
      secretHex: row.secret_hex ?? '',
    }));
  }

  /**
   * Write a channel slot on the device. `secretHex` must decode to 16 bytes
   * (AES-128). Re-syncs the DB from the device afterwards so any side-effect
   * (e.g. the firmware normalising the name) is reflected immediately.
   *
   * `scope` (#3667) is a MeshMonitor-owned region tag the device never stores;
   * when provided it is persisted to the DB row AFTER the device re-sync (which
   * preserves but never sets scope). `undefined` leaves any existing scope
   * untouched; `null`/'' clears it. Plain region name, no leading '#'.
   */
  async setChannel(idx: number, name: string, secretHex: string, scope?: string | null): Promise<void> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      throw new Error('setChannel: MeshCore source is not in Companion mode');
    }
    this.assertNoChannelReorder('setChannel');
    const response = await this.sendBridgeCommand('set_channel', {
      idx,
      name,
      secret_hex: secretHex,
    });
    if (!response.success) {
      throw new Error(response.error || 'set_channel failed');
    }
    await this.syncChannelsFromDevice();
    if (scope !== undefined) {
      await databaseService.channels.updateChannelScope(idx, (scope || '').trim() || null, this.sourceId);
      // A scope change may affect the next send on this channel — force a
      // re-assert rather than trusting the cached device scope.
      this.activeFloodScope = undefined;
      // The known-scope set used to resolve received-message scopes changed.
      void this.refreshKnownScopes();
    }
  }

  /**
   * Delete a channel slot on the device. Re-syncs the DB from the device
   * afterwards so the local mirror reflects the firmware's view.
   *
   * Deleting idx 0 is intentionally allowed (see the channelId===0 guard on
   * `PUT /channels/:id`, which blocks writes but not deletes) — it is the
   * recovery path for a channel that got misconfigured onto slot 0 before
   * this reservation existed. The re-sync below will find slot 0 reporting
   * empty and re-seed the synthetic "Public" placeholder (#4733) — this is
   * the intended outcome, not a bug: "delete channel 0" always resolves to
   * "channel 0 is Public again," never to "channel 0 has no DB row."
   */
  async deleteChannel(idx: number): Promise<void> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      throw new Error('deleteChannel: MeshCore source is not in Companion mode');
    }
    this.assertNoChannelReorder('deleteChannel');
    const response = await this.sendBridgeCommand('delete_channel', { idx });
    if (!response.success) {
      throw new Error(response.error || 'delete_channel failed');
    }
    await this.syncChannelsFromDevice();
  }

  // ============ On-device channel reorder (#5379) ============

  /** Per-write budget for one CMD_SET_CHANNEL + read-back pair. */
  private static readonly CHANNEL_WRITE_TIMEOUT_MS = 15_000;
  /** A failed slot write is retried this many extra times before giving up. */
  private static readonly CHANNEL_WRITE_RETRIES = 1;

  /** True while an on-device channel reorder is writing to the companion. */
  isChannelReorderInProgress(): boolean {
    return this.channelReorder !== null;
  }

  private assertNoChannelReorder(op: string): void {
    if (this.channelReorder) {
      throw new ChannelReorderPlanError(
        `${op}: a channel reorder is running on this device; try again when it finishes`,
        'REORDER_IN_PROGRESS',
      );
    }
  }

  /**
   * While a reorder is writing, the firmware files an incoming channel message
   * under whichever slot holds that channel right now (the lowest match), which
   * may be a temporary one. Map it back to the channel's ORIGINAL slot: the
   * remap after a successful reorder moves it with the rest of the history,
   * and after a rollback the original slot is correct as it stands.
   */
  private reorderSafeChannelIdx(idx: number): number {
    const r = this.channelReorder;
    if (!r || !Number.isInteger(idx)) return idx;
    const now = r.believed[idx];
    if (now === undefined || now === UNKNOWN_SLOT || now === null) return idx;
    const home = r.original.findIndex((v) => sameSlotValue(v, now));
    return home >= 0 ? home : idx;
  }

  /**
   * Channel sends issued while a reorder runs wait for it, then follow their
   * channel to its new slot. The caller picked the slot from the old layout.
   */
  private async channelIdxAfterReorder(channelIdx: number | undefined): Promise<number | undefined> {
    const r = this.channelReorder;
    if (!r || channelIdx === undefined) return channelIdx;
    const result = await r.done;
    if (result.status !== 'applied') return channelIdx;
    return moveMap(result.remap.appliedMoves).get(channelIdx) ?? channelIdx;
  }

  /** Read the whole slot table; index = slot. */
  private async readChannelTable(): Promise<SlotValue[]> {
    const res = await this.sendBridgeCommand('get_channel_table', {}, 30_000);
    if (!res.success) {
      throw new ChannelReorderPlanError(
        `Could not read the channel table from the device: ${res.error || 'no response'}`,
        'TABLE_READ_FAILED',
      );
    }
    const rows: Array<{ channel_idx: number; name?: string; secret_hex?: string }> =
      Array.isArray(res.data) ? res.data : [];
    return rows.map((row, i) => {
      if (Number(row.channel_idx) !== i) {
        throw new ChannelReorderPlanError(
          `Channel table read came back out of order (slot ${i} reported as ${row.channel_idx})`,
          'TABLE_READ_FAILED',
        );
      }
      return toSlotValue({ name: row.name ?? '', secretHex: row.secret_hex ?? '' });
    });
  }

  private static describeSlots(table: BelievedSlotValue[]): ChannelReorderSlotReport[] {
    const out: ChannelReorderSlotReport[] = [];
    table.forEach((v, slot) => {
      if (slot === 0) return;
      if (v === UNKNOWN_SLOT) out.push({ slot, name: null, unknown: true });
      else if (v !== null) out.push({ slot, name: v.name });
    });
    return out;
  }

  /**
   * Run `steps` one verified write at a time, updating `believed` after each.
   * Stops at the first write that does not verify (after a retry).
   */
  private async executeChannelWrites(
    steps: ReturnType<typeof planReorderWrites>,
    believed: BelievedSlotValue[],
    label: string,
  ): Promise<{ ok: true; writes: number } | { ok: false; writes: number; error: string }> {
    let writes = 0;
    for (const step of steps) {
      const name = step.value?.name ?? '';
      const secretHex = step.value?.secretHex ?? '0'.repeat(32);
      let lastError = '';
      let done = false;
      for (let attempt = 0; attempt <= MeshCoreManager.CHANNEL_WRITE_RETRIES && !done; attempt++) {
        // Assume the write lands: the firmware applies it within a few ms,
        // long before our read-back returns, so a channel message it files
        // under this slot meanwhile is most likely for the NEW channel
        // (reorderSafeChannelIdx). Corrected below if the write fails.
        believed[step.slot] = step.value;
        let res: BridgeResponse;
        try {
          res = await this.sendBridgeCommand(
            'set_channel_verified',
            { idx: step.slot, name, secret_hex: secretHex, timeout_ms: MeshCoreManager.CHANNEL_WRITE_TIMEOUT_MS },
            MeshCoreManager.CHANNEL_WRITE_TIMEOUT_MS + 5_000,
          );
        } catch (err) {
          res = { id: '', success: false, error: (err as Error).message };
        }
        writes++;
        const data = res.data as { verified?: boolean; channel_idx?: number; name?: string; secret_hex?: string } | undefined;
        if (res.success && data?.verified) {
          believed[step.slot] = step.value;
          done = true;
          break;
        }
        // Record what the read-back actually showed, when it was for this slot.
        believed[step.slot] = res.success && data && Number(data.channel_idx) === step.slot
          ? toSlotValue({ name: data.name ?? '', secretHex: data.secret_hex ?? '' })
          : UNKNOWN_SLOT;
        lastError = res.success
          ? `slot ${step.slot} did not read back as written`
          : `slot ${step.slot} write failed: ${res.error || 'no response'}`;
        logger.warn(`[MeshCore:${this.sourceId}] channel ${label}: ${lastError} (attempt ${attempt + 1})`);
      }
      if (!done) return { ok: false, writes, error: lastError };
    }
    return { ok: true, writes };
  }

  /**
   * Write the original layout back. Plans from what we believe the device
   * holds now (UNKNOWN for a slot we could not confirm), then confirms with a
   * full re-read.
   */
  private async rollbackChannelReorder(
    original: SlotValue[],
    believed: BelievedSlotValue[],
    cause: string,
    writesSoFar: number,
  ): Promise<ChannelReorderResult> {
    const target = new Map<number, SlotValue>();
    believed.forEach((v, slot) => {
      if (slot > 0 && !sameSlotValue(v, original[slot])) target.set(slot, original[slot]);
    });
    let rollbackWrites = 0;
    let rollbackError = '';
    try {
      const steps = planReorderWrites(believed, target);
      const run = await this.executeChannelWrites(steps, believed, 'reorder rollback');
      rollbackWrites = run.writes;
      if (!run.ok) rollbackError = run.error;
    } catch (err) {
      rollbackError = (err as Error).message;
    }

    // Confirm with a fresh read either way: it is the only ground truth.
    let finalTable: SlotValue[] | null = null;
    try {
      finalTable = await this.readChannelTable();
    } catch (err) {
      rollbackError = rollbackError || (err as Error).message;
    }
    if (!rollbackError && finalTable && finalTable.length === original.length
      && finalTable.every((v, i) => sameSlotValue(v, original[i]))) {
      logger.warn(`[MeshCore:${this.sourceId}] channel reorder rolled back after: ${cause}`);
      return { status: 'rolled_back', error: cause, writes: writesSoFar, rollbackWrites };
    }
    if (!rollbackError) rollbackError = 'the device did not read back in its original layout';
    logger.error(`[MeshCore:${this.sourceId}] channel reorder rollback FAILED (${rollbackError}) after: ${cause}`);
    return {
      status: 'inconsistent',
      error: cause,
      rollbackError,
      deviceSlots: MeshCoreManager.describeSlots(finalTable ?? believed),
    };
  }

  /**
   * Rewrite the companion's channel slots into `order` (#5379).
   *
   * `order` lists the CURRENT slot index of every configured channel in slots
   * 1+, in the wanted order; the result packs them into slots 1..n. Slot 0
   * (Public) never moves. Sequence:
   *
   *  1. Read the full slot table twice (and check it against the firmware's
   *     MAX_GROUP_CHANNELS when known). Two reads that disagree, or a short
   *     read, abort before any write.
   *  2. Plan writes that never remove the last copy of a channel
   *     (meshcoreChannelReorder.ts), using one free slot as scratch for cycles.
   *  3. Write each slot with CMD_SET_CHANNEL and read it back.
   *  4. Re-read the whole table and compare with the target.
   *  5. Remap every stored slot reference in one DB transaction.
   *
   * Any failure in 3-5 writes the original layout back and confirms it. The
   * DB is only touched after the device is confirmed in the new layout.
   * Channel writes are serial-link config: nothing goes over the air.
   */
  async reorderChannels(order: number[]): Promise<ChannelReorderResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      throw new ChannelReorderPlanError('Channel reorder needs a Companion device', 'NOT_COMPANION');
    }
    if (!this.connected || !this.nativeBackend) {
      throw new ChannelReorderPlanError('The MeshCore device is not connected', 'NOT_CONNECTED');
    }
    this.assertNoChannelReorder('reorderChannels');

    let resolveDone!: (r: ChannelReorderResult) => void;
    const done = new Promise<ChannelReorderResult>((resolve) => { resolveDone = resolve; });
    this.channelReorder = { original: [], believed: [], done };
    let result: ChannelReorderResult = { status: 'unchanged' };
    let resyncMirror = false;
    try {
      result = await this.runChannelReorder(order);
      return result;
    } catch (err) {
      // The page built its order from the DB mirror. When that disagrees with
      // the device (e.g. a row kept from a truncated scan), resync from the
      // full table we just read so "reload and try again" actually works.
      if (err instanceof ChannelReorderPlanError && err.code === 'ORDER_MISMATCH') resyncMirror = true;
      throw err;
    } finally {
      resolveDone(result);
      this.channelReorder = null;
      if (resyncMirror) {
        await this.syncChannelsFromDevice().catch(() => { /* best effort */ });
      }
      if (result.status !== 'unchanged') {
        // The DB mirror, the secret cache and the flood-scope cache are all
        // slot-keyed; rebuild them from the device's final state.
        await this.syncChannelsFromDevice().catch((err) => {
          logger.warn(`[MeshCore:${this.sourceId}] post-reorder channel sync failed: ${(err as Error).message}`);
        });
        this.activeFloodScope = undefined;
        void this.refreshKnownScopes();
      }
    }
  }

  private async runChannelReorder(order: number[]): Promise<ChannelReorderResult> {
    const state = this.channelReorder!;

    // 1. Read and cross-check the slot table.
    const first = await this.readChannelTable();
    const second = await this.readChannelTable();
    if (first.length !== second.length || first.some((v, i) => !sameSlotValue(v, second[i]))) {
      throw new ChannelReorderPlanError(
        'Two reads of the channel table disagreed, so the device state is not certain. Nothing was changed; try again.',
        'TABLE_READ_FAILED',
      );
    }
    const info = await this.deviceQuery();
    if (info?.maxChannels && first.length !== info.maxChannels) {
      throw new ChannelReorderPlanError(
        `Read ${first.length} channel slots but the device reports ${info.maxChannels}. Nothing was changed; try again.`,
        'TABLE_READ_FAILED',
      );
    }

    // 2. Plan.
    const { target, moves } = buildReorderTarget(first, order);
    if (target.size === 0) return { status: 'unchanged' };
    const steps = planReorderWrites(first, target);
    const check = verifyPlan(first, target, steps);
    if (!check.ok) {
      throw new ChannelReorderPlanError(`Refusing an unsafe reorder plan: ${check.reason}`, 'PLAN_DID_NOT_CONVERGE');
    }
    state.original = first;
    state.believed = first.slice();
    logger.info(
      `[MeshCore:${this.sourceId}] channel reorder: ${moves.map((m) => `${m.from}→${m.to}`).join(', ')} ` +
      `(${steps.length} slot write(s))`,
    );

    // 3. Write.
    const run = await this.executeChannelWrites(steps, state.believed, 'reorder');
    if (!run.ok) {
      return this.rollbackChannelReorder(first, state.believed, run.error, run.writes);
    }

    // 4. Confirm the whole table.
    const expected: SlotValue[] = first.map((v, slot) => (target.has(slot) ? target.get(slot)! : v));
    let after: SlotValue[];
    try {
      after = await this.readChannelTable();
    } catch (err) {
      return this.rollbackChannelReorder(first, state.believed, (err as Error).message, run.writes);
    }
    if (after.length !== expected.length || after.some((v, i) => !sameSlotValue(v, expected[i]))) {
      after.forEach((v, i) => { state.believed[i] = v; });
      return this.rollbackChannelReorder(
        first,
        state.believed,
        'the device did not read back in the new layout',
        run.writes,
      );
    }

    // 5. Remap stored references. The device is confirmed; a DB failure here
    //    puts the device back so the two never disagree.
    let remap: ChannelRemapSummary;
    try {
      remap = await remapMeshCoreChannelReferences(this.sourceId, moves);
    } catch (err) {
      logger.error(`[MeshCore:${this.sourceId}] channel reorder: remap failed, restoring device layout`, err);
      return this.rollbackChannelReorder(
        first,
        state.believed,
        `saving the new slot numbers failed: ${(err as Error).message}`,
        run.writes,
      );
    }

    // From here the reorder is committed on both sides; nothing below may
    // turn it into a failure.
    try {
      this.applyChannelMovesInMemory(remap.appliedMoves);
      dataEventEmitter.emitMeshCoreChannelsReordered({ moves: remap.appliedMoves }, this.sourceId);
      // Connected Virtual Node apps cached the old slot list, and the companion
      // protocol has no "channels changed" push. A stale app would file new
      // messages under the wrong channel and, worse, SEND on the wrong one.
      // Drop them so they reconnect and read the new list.
      if (this.virtualNodeServer) {
        const dropped = this.virtualNodeServer.disconnectAllClients('channel slots were reordered');
        if (dropped > 0) {
          logger.info(`[MeshCore:${this.sourceId}] channel reorder: disconnected ${dropped} Virtual Node client(s) so they re-read channels`);
        }
      }
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] channel reorder: post-apply notify failed: ${(err as Error).message}`);
    }
    logger.info(
      `[MeshCore:${this.sourceId}] channel reorder applied: ${run.writes} write(s); remapped ` +
      `${remap.messages} message(s), ${remap.channels} channel row(s), ${remap.readMarkers} read marker(s), ` +
      `${remap.permissionsMoved} grant(s)` +
      (remap.permissionsDropped ? `, dropped ${remap.permissionsDropped} grant(s) for slots 8+` : '') +
      (remap.settingsUpdated.length ? `; settings ${remap.settingsUpdated.join(', ')}` : ''),
    );
    return { status: 'applied', moves, writes: run.writes, remap };
  }

  /** Move `channel-N` keys in the in-memory message pool to their new slot. */
  private applyChannelMovesInMemory(moves: ChannelMove[]): void {
    // In-flight echo matching and one-shot channel resends carry a slot too;
    // a resend must go out on the channel's new slot.
    const slotMap = moveMap(moves);
    for (const entry of this.pendingChannelSends.values()) {
      entry.channelIdx = slotMap.get(entry.channelIdx) ?? entry.channelIdx;
    }
    for (const entry of this.pendingChannelRetries.values()) {
      entry.channelIdx = slotMap.get(entry.channelIdx) ?? entry.channelIdx;
    }
    const map = new Map(moves.map((m) => [`channel-${m.from}`, `channel-${m.to}`]));
    this.messages = this.messages.map((m) => {
      const from = map.get(m.fromPublicKey);
      const to = m.toPublicKey ? map.get(m.toPublicKey) : undefined;
      if (!from && !to) return m;
      return { ...m, ...(from ? { fromPublicKey: from } : {}), ...(to ? { toPublicKey: to } : {}) };
    });
  }

  /**
   * Read the device's channel list and mirror CONFIGURED slots into the
   * shared `channels` table, scoped by this manager's sourceId. The 16-byte
   * AES secret is stored base64-encoded in the existing `psk` column.
   * Meshtastic-only columns (role, uplinkEnabled, downlinkEnabled,
   * positionPrecision) are left null for MeshCore rows.
   *
   * Empty/unconfigured slots are filtered out. MeshCore Companion firmware
   * does NOT error when `GetChannel(idx)` is called on an unused slot — it
   * returns a success response with an empty name and an all-zero 16-byte
   * secret. meshcore.js's `getChannels()` enumerates until the firmware
   * errors, so without this filter the whole slot table (MAX_CHANNELS,
   * typically 40 on Companion builds) leaks into the UI.
   *
   * After syncing the configured slots we also delete any stale DB rows for
   * this source whose idx the device POSITIVELY REPORTED as unconfigured — so
   * an out-of-band delete via meshcore-cli is reflected on the next sync, and a
   * previous "leaked empty slots" install gets cleaned up.
   *
   * A slot the device did not report at all is deliberately left alone. That
   * distinction matters because `getChannels()` enumerates until the firmware
   * errors: a timeout or hiccup part-way through the scan truncates the list
   * rather than failing it, so slot 0 can come back alone while slots 1..n are
   * simply missing. Treating "absent" as "deleted" turned a transient read into
   * permanent loss of the channel definition — observed in the field, where a
   * second configured channel vanished from the UI while its messages (a
   * different table) survived. Absent is unknown, not empty.
   *
   * Mirrors the same decision `refreshContacts` already makes ("deliberately
   * won't wipe on empty") for the contact list.
   *
   * MeshCore has no push event for channel changes, so callers should invoke
   * this on connect and after every local write.
   */
  async syncChannelsFromDevice(): Promise<void> {
    if (this.channelReorder) {
      // Mid-reorder the table holds temporary copies; mirroring it would
      // write them into the DB. reorderChannels() syncs when it finishes.
      logger.debug(`[MeshCore:${this.sourceId}] channel sync skipped: reorder in progress`);
      return;
    }
    const channels = await this.listChannels();
    const configured = channels.filter(ch => isConfiguredMeshCoreChannel(ch));
    // Before the mirror below forgets which key each slot held.
    const archived = await this.archiveReplacedChannels(channels, configured);

    for (const ch of configured) {
      const pskBase64 = ch.secretHex ? Buffer.from(ch.secretHex, 'hex').toString('base64') : null;
      await databaseService.channels.upsertChannel(
        {
          id: ch.channelIdx,
          name: ch.name,
          psk: pskBase64,
          // Meshtastic-only fields explicitly nulled for MeshCore rows
          role: null,
          uplinkEnabled: null,
          downlinkEnabled: null,
          positionPrecision: null,
        },
        this.sourceId,
        { allowBlankName: true },
      );
    }

    // Slot 0 is MeshCore's implicit "Public" broadcast channel. Firmware
    // reports it exactly like an empty slot (no name, all-zero secret), so it
    // never lands in `configured` above and would otherwise have no DB row at
    // all — invisible to every DB-driven consumer (Automation Engine channel
    // picker, auto-ack/auto-announce pickers, etc — issue #4733). Seed a
    // synthetic placeholder whenever the device hasn't reported a REAL
    // channel 0 of its own, so "Public" always has a stable DB identity.
    if (!configured.some(ch => ch.channelIdx === 0)) {
      await databaseService.channels.upsertChannel(
        {
          id: 0,
          name: MESHCORE_PUBLIC_CHANNEL_NAME,
          psk: null,
          role: null,
          uplinkEnabled: null,
          downlinkEnabled: null,
          positionPrecision: null,
        },
        this.sourceId,
        { allowBlankName: true },
      );
    }

    // Reconcile: remove DB rows for slots the device positively reported as
    // unconfigured. This covers (a) out-of-band deletes via meshcore-cli and
    // (b) cleanup of legacy installs that had unconfigured-slot rows from
    // before the filter landed.
    //
    // `reportedIdxSet` is every slot the firmware actually answered for. A row
    // whose idx is NOT in it carries no evidence either way — the enumeration
    // may simply have stopped short — so it is preserved. Only "reported AND
    // not configured" is treated as a delete. Slot 0 is exempt outright: it
    // always carries either the device's real channel or the synthetic
    // "Public" placeholder seeded just above, never a stale row to clean up.
    const reportedIdxSet = new Set(channels.map(ch => ch.channelIdx));
    const configuredIdxSet = new Set(configured.map(ch => ch.channelIdx));
    const existing = await databaseService.channels.getAllChannels(this.sourceId);
    let removed = 0;
    let preserved = 0;
    for (const row of existing) {
      if (row.id === 0) continue;
      if (configuredIdxSet.has(row.id)) continue;
      if (!reportedIdxSet.has(row.id)) {
        // Unreported: the scan never reached this slot. Leave it be.
        preserved++;
        continue;
      }
      await databaseService.channels.deleteChannel(row.id, this.sourceId);
      removed++;
    }

    if (preserved > 0) {
      logger.warn(
        `[MeshCore:${this.sourceId}] Channel scan returned ${channels.length} slot(s); ` +
        `kept ${preserved} DB row(s) the device did not report (possible truncated read). ` +
        'Re-run a sync once the device is responsive to reconcile properly.',
      );
    }

    await this.refreshChannelSecrets();

    // The mirror is saved, so clients that refetch on these events see it.
    if (archived.length > 0) dataEventEmitter.emitMeshCoreChannelsReordered({ moves: archived }, this.sourceId);
    const restored = await this.restoreReturnedChannels(configured);
    if (restored.length > 0) dataEventEmitter.emitMeshCoreChannelsReordered({ moves: restored }, this.sourceId);

    logger.debug(
      `[MeshCore:${this.sourceId}] Synced ${configured.length} configured channel(s) from device ` +
      `(filtered out ${channels.length - configured.length} empty slot(s)` +
      (removed > 0 ? `, removed ${removed} stale DB row(s))` : ')'),
    );
  }

  /** Set once this process has looked for messages left on empty slots (#7003). */
  private oldSlotSweepDone = false;

  /**
   * Messages are filed by slot number, so a slot that gets another key would
   * show the old channel's history under the new one (#7003). For every slot
   * the device reports with a different key (or none) than the `channels` row
   * recorded, move the slot's messages to an index derived from the OLD key.
   * They then list as a read-only removed channel (#7004) behind the keyed
   * read gate. A failure throws, so the row keeps the old key and the next
   * sync tries again.
   */
  private async archiveReplacedChannels(
    reported: MeshCoreChannel[],
    configured: MeshCoreChannel[],
  ): Promise<ChannelMove[]> {
    const publicHex = Buffer.from(MESHCORE_PUBLIC_CHANNEL_SECRET).toString('hex');
    const newSecret = new Map(configured.map(ch => [ch.channelIdx, ch.secretHex?.toLowerCase() ?? null]));
    const rows = new Map((await databaseService.channels.getAllChannels(this.sourceId)).map(r => [Number(r.id), r]));
    const moves: ChannelMove[] = [];

    const archive = async (slot: number, channelIdx: number, keyFingerprint: string, name: string) => {
      // A resend still waiting would go out on whatever channel has the slot now.
      for (const [id, retry] of this.pendingChannelRetries) {
        if (retry.channelIdx !== slot) continue;
        clearTimeout(retry.timer);
        this.pendingChannelRetries.delete(id);
      }
      const count = await databaseService.meshcoreChannelRemap.archiveChannelSlot(
        this.sourceId, slot, { channelIdx, keyFingerprint, name },
      );
      this.refileMessagesInMemory(slot, channelIdx, null, keyFingerprint);
      if (count > 0) {
        moves.push({ from: slot, to: channelIdx });
        logger.info(`[MeshCore:${this.sourceId}] slot ${slot} no longer holds "${name}"; kept its ${count} message(s) as a removed channel`);
      }
    };

    for (const { channelIdx: slot } of reported) {
      const row = rows.get(slot);
      const oldHex = pskToHex(row?.psk)?.toLowerCase();
      if (!row || !oldHex) continue;
      // An empty slot 0 is still the firmware's Public channel.
      const now = newSecret.get(slot) ?? (slot === 0 ? publicHex : null);
      if (now === oldHex) continue;
      await archive(slot, keyedChannelIndex(oldHex), channelKeyFingerprint(oldHex), row.name ?? '');
    }

    // Messages left by a channel deleted before this code existed: the slot is
    // empty and no row says whose they were. File them apart now, so the next
    // channel to take the slot starts clean.
    if (!this.oldSlotSweepDone && reported.length > 0) {
      try {
        const empty = new Set(reported.map(ch => ch.channelIdx)
          .filter(slot => slot !== 0 && !newSecret.has(slot) && !rows.has(slot)));
        for (const slot of await databaseService.meshcoreChannelRemap.listUnkeyedMessageSlots(this.sourceId)) {
          if (!empty.has(slot)) continue;
          await archive(slot, MESHCORE_OLD_SLOT_BASE + slot, MESHCORE_UNRESOLVED_KEY_FINGERPRINT, `Old slot ${slot}`);
        }
        this.oldSlotSweepDone = true;
      } catch (err) {
        logger.warn(`[MeshCore:${this.sourceId}] could not check empty slots for old messages: ${(err as Error).message}`);
      }
    }
    return moves;
  }

  /**
   * A key that is in a slot again takes back the messages stored under it,
   * whichever slot it is in now (#7003). Best effort: a failure leaves them
   * listed as a removed channel, and the next sync tries again.
   */
  private async restoreReturnedChannels(configured: MeshCoreChannel[]): Promise<ChannelMove[]> {
    const moves: ChannelMove[] = [];
    try {
      const stored = new Set((await databaseService.meshcore.getKeyedChannelSummaries(this.sourceId))
        .map(s => `${s.channelKey} ${s.keyFingerprint}`));
      if (stored.size === 0) return moves;
      for (const { channelIdx: slot, secretHex } of configured) {
        if (!secretHex) continue;
        const from = keyedChannelIndex(secretHex.toLowerCase());
        const fingerprint = channelKeyFingerprint(secretHex.toLowerCase());
        // `delete` so that a key held in two slots goes to the first one only.
        if (!stored.delete(`channel-${from} ${fingerprint}`)) continue;
        const count = await databaseService.meshcoreChannelRemap.restoreChannelSlot(this.sourceId, slot, from, fingerprint);
        this.refileMessagesInMemory(from, slot, fingerprint, null);
        moves.push({ from, to: slot });
        logger.info(`[MeshCore:${this.sourceId}] returned ${count} stored message(s) to channel slot ${slot}`);
      }
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] could not return stored messages to their channel: ${(err as Error).message}`);
    }
    return moves;
  }

  /** The in-memory half of an archive or restore: rows with fingerprint `had` move and get `gets`. */
  private refileMessagesInMemory(from: number, to: number, had: string | null, gets: string | null): void {
    const fromKey = MeshCoreManager.channelPublicKey(from);
    const toKey = MeshCoreManager.channelPublicKey(to);
    this.messages = this.messages.map((m) => {
      if ((m.keyFingerprint ?? null) !== had) return m;
      if (m.fromPublicKey === fromKey) return { ...m, fromPublicKey: toKey, keyFingerprint: gets };
      if (m.toPublicKey === fromKey) return { ...m, toPublicKey: toKey, keyFingerprint: gets };
      return m;
    });
  }

  // ============ Direct Serial Methods (for Repeater) ============

  /**
   * Connect via serial port directly (for Repeater detection)
   */
  private async connectSerialDirect(): Promise<void> {
    if (!this.config?.serialPort) {
      throw new Error('Serial port not configured');
    }

    // Check the path against the same allow-list the native/Companion backend
    // uses (#5178) — but WARN ONLY, never refuse. The Repeater path has never
    // validated, so a path the allow-list doesn't recognise (a socat/virtual
    // PTY outside /dev, a symlink in a home directory) connects today.
    // Rejecting one would break a working deployment for no safety gain: the
    // value only ever reaches the serialport library, never a shell. So an
    // unrecognised path is logged and passed through, which still surfaces a
    // typo early instead of leaving it to whatever serialport reports.
    const path = this.config.serialPort;
    try {
      this.sanitizeSerialPort(path);
    } catch {
      logger.warn(
        `[MeshCore:${this.sourceId}] Serial port "${path}" is not a recognised device path — ` +
        'connecting anyway. A USB device is normally /dev/ttyACM0 or a stable ' +
        '/dev/serial/by-id/... name.',
      );
    }

    if (!SerialPort || !ReadlineParser) {
      throw new Error('Serial port support not loaded');
    }

    const SerialPortClass = SerialPort;
    const ReadlineParserClass = ReadlineParser;

    await new Promise<void>((resolve, reject) => {
      const port = new SerialPortClass({
        path,
        baudRate: this.config!.baudRate || 115200,
      });
      this.serialPort = port;
      let opened = false;

      this.parser = port.pipe(new ReadlineParserClass({ delimiter: '\n' }));

      port.on('open', () => {
        logger.info(`[MeshCore] Serial port opened: ${this.config!.serialPort}`);
        opened = true;
        resolve();
      });

      port.on('error', (err: Error) => {
        logger.error('[MeshCore] Serial port error:', err);
        // Before open this fails the connect; after open it is a lost link (#5563).
        if (opened) this.handleSerialPortLost(port, `error: ${err.message}`);
        else reject(err);
      });

      // A USB unplug or a device reset closes the port under us (#5563).
      port.on('close', () => {
        this.handleSerialPortLost(port, 'closed');
      });

      this.parser.on('data', (data: string) => {
        this.handleSerialData(data.trim());
      });
    });

    // Wake up the repeater CLI with a CR and discard any buffered data
    await new Promise<void>((resolve) => {
      this.serialPort!.write('\r');
      setTimeout(() => {
        this.serialPort!.flush(() => resolve());
      }, 500);
    });
  }

  /**
   * Close direct serial connection
   */
  private async closeSerialDirect(): Promise<void> {
    if (this.serialPort?.isOpen) {
      await new Promise<void>((resolve) => {
        this.serialPort!.close(() => resolve());
      });
    }
    this.serialPort = null;
    this.parser = null;
  }

  /**
   * Handle incoming serial data.
   *
   * Every line is classified first (#5500). Unsolicited firmware log output
   * (`RAW:` / `RX` / `TX` lines from `MESH_PACKET_LOGGING` builds, `DEBUG:`
   * lines from `MESH_DEBUG` builds) never reaches `serial_data`, so it can't
   * be mistaken for a command reply or trip a reply terminator. RAW and RX
   * lines feed the Packet Monitor instead.
   */
  private handleSerialData(data: string): void {
    logger.debug(`[MeshCore] RX: ${this.isRepeaterSecretWindow() ? '[redacted]' : data}`);

    const line = classifyRepeaterSerialLine(data);
    if (isRepeaterStreamingLine(line.kind)) {
      if (line.kind === 'raw' || line.kind === 'rx') {
        this.repeaterPacketPairer.feed(line);
      }
      return;
    }

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      this.emit('serial_data', data);
    }

    if (data.startsWith('MSG:')) {
      this.handleIncomingMessage(data);
    }
  }

  /**
   * One frame from a `MESH_PACKET_LOGGING` repeater's `RAW:` line (#5500),
   * decoded with the same structural parser the MQTT observer ingest uses and
   * handed to the Packet Monitor path. `handleOtaPacket` applies the
   * packet-log enable gate. Receive-only side effects only: nothing is sent.
   */
  private async handleRepeaterRawPacket(p: RepeaterRawPacket): Promise<void> {
    if (!this.repeaterPacketStreamSeen) {
      this.repeaterPacketStreamSeen = true;
      logger.info(`[MeshCore:${this.sourceId}] Repeater is streaming packets over serial (MESH_PACKET_LOGGING build)`);
    }
    this.ingestRepeaterTrace(p);
    const frame = parseObserverFrame(p.rawHex);
    if (!frame.ok) {
      logger.debug(`[MeshCore:${this.sourceId}] Repeater RAW line did not parse as a MeshCore frame; skipped`);
      return;
    }
    // #5553 / #5551: adverts and channel text become Nodes and Messages
    // whenever the repeater streams RAW — NOT gated on the packet-log opt-in,
    // which only governs the Packet Monitor rows below.
    void this.ingestRepeaterFrame(p, frame.payloadType, frame.hopCount, frame.hops, frame.routeType);
    const enumName = (lookup: () => string): string | null => {
      try {
        const name = lookup();
        return typeof name === 'string' && name.length > 0 ? name : null;
      } catch {
        return null;
      }
    };
    await this.handleOtaPacket({
      payload_type: frame.payloadType,
      payload_type_string: enumName(() => getPayloadTypeName(frame.payloadType)),
      route_type: frame.routeType,
      route_type_string: enumName(() => getRouteTypeName(frame.routeType)),
      path_len_raw: frame.pathLenRaw,
      hop_count: frame.hopCount,
      path_hops: frame.hops,
      snr: p.snr,
      rssi: p.rssi,
      payload_size: frame.totalBytes,
      raw_hex: p.rawHex,
    });
  }

  /**
   * Store the per-hop SNRs of one heard TRACE (#5722, #5742). One path for
   * both source types. Receive-only: sends nothing.
   *
   * A Repeater's own key comes from `get public.key`; its `localNode.publicKey`
   * is a placeholder and must not be stored as a link end.
   */
  private storeTraceData(data: TraceDataEvent, options: TraceIngestOptions = {}): void {
    const localKey = this.deviceType === MeshCoreDeviceType.REPEATER
      ? this.repeaterPublicKey
      : this.localNode?.publicKey ?? null;
    void meshcoreTraceIngestService.ingest(this.sourceId, data, localKey, options);
  }

  /**
   * #5742: a TRACE in a Repeater's RAW stream feeds the same hop-SNR store a
   * Companion's TraceData push does. The packet is read as heard: it may be
   * part-way along its path, and the paired RX line gives the SNR at which
   * this repeater heard whoever sent it. Not gated on the packet-log opt-in.
   */
  private ingestRepeaterTrace(p: RepeaterRawPacket): void {
    if (this.deviceType !== MeshCoreDeviceType.REPEATER) return;
    const packet = decodeTracePacket(p.rawHex);
    if (!packet) return;
    this.storeTraceData(traceDataEventFromPacket(packet, p.snr), { inFlight: true });
  }

  /**
   * Turn one RAW frame into node / message knowledge (#5553, #5551). Pure RX:
   * nothing here sends. Best-effort: a decode or DB failure never breaks the
   * serial stream.
   */
  async ingestRepeaterFrame(
    p: RepeaterRawPacket,
    payloadType: number,
    hopCount: number | null | undefined,
    hops: string[] | null | undefined,
    routeType?: number | null,
  ): Promise<void> {
    try {
      if (payloadType === MESHCORE_PAYLOAD_ADVERT) {
        await this.ingestRepeaterAdvert(p.rawHex, computeMeshCoreHopsAway(routeType, hopCount));
      } else if (payloadType === MESHCORE_PAYLOAD_GRP_TXT) {
        await this.ingestRepeaterGroupText(p, hopCount, hops);
      }
      // GRP_DATA (0x06) is not decoded: ChannelCrypto only parses the GRP_TXT
      // plaintext layout. See services/meshcoreFrameIngest.ts.
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] Repeater frame ingest failed: ${(err as Error).message}`);
    }
  }

  /**
   * ADVERT heard by the local repeater → a node on this source (#5553).
   *
   * Automation stays quiet, per the maintainer decision on #5553: no
   * `trigger.nodeDiscovered` / `trigger.nodeUpdated` event. A logging repeater
   * hears every advert in range, and an automation per advert would turn
   * passive discovery into a flood. The contact-updated socket event fires so
   * an open Nodes list refreshes live (it drives no automation).
   *
   * A "new node" NOTIFICATION is on since #6306, behind the shared
   * {@link NewNodeAlertTracker} (48 h learning window, 10 alerts per hour), and only
   * for a node whose signature verified and whose row this advert created. See
   * {@link maybeAlertRepeaterNewNode}. Auto Welcome never runs here.
   *
   * The node's `repeaterNeighborAt` is left untouched, so an advert-only node
   * is never taken for a zero-hop neighbour; only the `neighbors` poll sets it.
   * SNR/RSSI are not written either: on a repeater source those mean the
   * neighbour-table link, and an advert's RX signal is the LAST hop's, not the
   * sender's.
   *
   * The relay count IS ours to record (#6220): `heardHops` is how many hops
   * the copy we heard took to reach this repeater, stored as `pathLen` — the
   * same number a companion's firmware learns as `out_path_len` from a flood
   * advert. See {@link shortestAdvertHops} for repeat copies.
   */
  private async ingestRepeaterAdvert(rawHex: string, heardHops: number | null = null): Promise<void> {
    const now = Date.now();
    const ingested = await ingestAdvertFrame(rawHex, this.sourceId, {
      // We heard it just now; the sender's clock may be wrong or unset.
      lastHeardMs: now,
      skipPublicKey: this.repeaterPublicKey,
      // P7a (#6254): the verify is one Ed25519 check per advert already heard.
      verifySignature: 'always',
      heardHops: this.shortestAdvertHops(rawHex, heardHops, now),
    });
    if (!ingested?.advert?.publicKey) return;
    const advert = ingested.advert;
    // #6273: only a verified signature may put a clock offset on a key.
    if (ingested.signatureVerified) {
      void this.sampleAdvertClock(advert.publicKey, Number(advert.timestamp), now);
    }
    await this.emitStoredContact(advert.publicKey);
    await this.maybeAlertRepeaterNewNode(ingested);
  }

  /**
   * #6306: raise a new-node notification for a Repeater advert, or not.
   *
   * Alerts only when all of these hold: this is a Repeater source, the advert's
   * signature verified, and the advert created this source's row (or the key
   * waits in the nameless-pending set, #5340). Then the gate decides. While it
   * is learning the node is dropped and never parked, so it cannot alert later.
   * The name comes from the STORED row (already sanitised), never from advert bytes.
   *
   * Sends nothing over the air: no Auto Welcome, no DM, no CLI write.
   */
  private async maybeAlertRepeaterNewNode(ingested: IngestedAdvert): Promise<void> {
    if (this.deviceType !== MeshCoreDeviceType.REPEATER) return;
    await maybeAlertGatedMeshCoreNewNode(this.newNodeAlerts, this.sourceId, ingested);
  }

  /**
   * #6220: a logging repeater hears one flood advert several times, once per
   * route it took, and the later copies are usually the LONGER routes. Every
   * copy has the same packet hash (the hash leaves the path out), so keep the
   * fewest hops seen per hash and return a value only for the first copy or a
   * shorter one; undefined leaves the stored `pathLen` alone. A new advert is
   * a new hash, so it always writes. In-memory and bounded: losing it on a
   * restart costs at most one longer-route write.
   */
  private shortestAdvertHops(rawHex: string, heardHops: number | null, now: number): number | undefined {
    if (heardHops === null) return undefined;
    const hash = meshCorePacketHashOrUndefined(rawHex);
    if (!hash) return heardHops;
    const seen = this.advertHopsByHash.get(hash);
    if (seen && now - seen.at < MeshCoreManager.ADVERT_HOPS_WINDOW_MS) {
      if (seen.hops <= heardHops) return undefined;
      seen.hops = heardHops;
      return heardHops;
    }
    this.advertHopsByHash.delete(hash);
    this.advertHopsByHash.set(hash, { hops: heardHops, at: now });
    // Insertion order is arrival order: drop expired entries from the front,
    // then the oldest beyond the cap.
    for (const [key, entry] of this.advertHopsByHash) {
      if (
        now - entry.at < MeshCoreManager.ADVERT_HOPS_WINDOW_MS
        && this.advertHopsByHash.size <= MeshCoreManager.ADVERT_HOPS_MAX_ENTRIES
      ) break;
      this.advertHopsByHash.delete(key);
    }
    return heardHops;
  }

  /**
   * Push the STORED row for `publicKey` to open clients as a contact update.
   *
   * A Repeater keeps no in-memory contact map, and the client replaces its
   * contact record with whatever this event carries. Sending the bare advert
   * therefore dropped the node's position from the map, and from Node
   * Details, as soon as an advert without coordinates arrived, though the
   * stored row kept them (#5632). The row is what `upsertNode` merged, so it
   * is also what a page reload would show.
   */
  private async emitStoredContact(publicKey: string): Promise<void> {
    const row = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, this.sourceId);
    if (!row) return;
    dataEventEmitter.emitMeshCoreContactUpdated(contactFromNodeRow(row), this.sourceId);
  }

  /**
   * GRP_TXT heard by the local repeater → a channel message on this source
   * (#5551), decrypted with a key stored on ANY source.
   *
   * The repeater holds no keys, so the message is filed under a keyed channel
   * index derived from the secret (`keyedChannelIndex`) and stamped with
   * `keySourceId` / `keyChannelIdx` / `keyFingerprint`. Every read path gates
   * the row on the viewer's access to that key (`utils/meshcoreKeyAccess.ts`),
   * so a key held on source X never shows its traffic to someone who cannot
   * read that channel on X.
   *
   * The id is content-derived, so the same flood heard via several
   * neighbours writes ONE row and emits ONE event — `insertMessage` returns
   * false for the copies. Messages that sound like our own (a sender name that
   * matches a local MeshCore node) are stored but flagged `selfOrigin`, so an
   * automation replying on a sibling companion cannot re-trigger itself when
   * this repeater hears the reply (#3914 feedback loop).
   */
  private async ingestRepeaterGroupText(
    p: RepeaterRawPacket,
    hopCount: number | null | undefined,
    hops: string[] | null | undefined,
  ): Promise<void> {
    const group = decodeMeshCorePacket(p.rawHex)?.payload?.groupText;
    if (!group) return;
    const plain = await decryptGroupTextFrame(group);
    if (!plain) return;
    await this.storeDecryptedGroupText(plain, {
      rawHex: p.rawHex,
      snr: p.snr,
      rssi: p.rssi,
      hopCount,
      hops,
      idPrefix: 'rpt',
    });
  }

  /**
   * A GRP_TXT frame this Companion heard over the air (`ota_packet`, LogRxData
   * 0x88), decrypted against MeshCore virtual channels (#5552) and any other
   * source's channel key the viewer may read — the same keys the Repeater RAW
   * path uses (#6159). Filed under a keyed channel index like that path, so the
   * existing `/api/channels/all` + `/channels/:idx/messages` machinery lists it
   * and gates it per-source and per-key. Pure RX: nothing is sent.
   *
   * Double-store guard: a channel SET on this Companion is ALSO delivered by
   * the firmware as a normal channel message, so a frame whose channel hash we
   * already hold a device key for (incl. the always-present Public slot) is
   * skipped here. Only virtual / cross-source keys reach storage, and a virtual
   * channel's decrypt count is incremented only for a message it actually
   * opened. Best-effort: a decode / DB failure never breaks the packet stream.
   */
  private async ingestCompanionGroupText(data: { raw_hex?: unknown; snr?: unknown; rssi?: unknown; hop_count?: unknown; path_hops?: unknown }): Promise<void> {
    try {
      const rawHex = typeof data?.raw_hex === 'string' ? data.raw_hex : null;
      if (!rawHex) return;
      const group = decodeMeshCorePacket(rawHex)?.payload?.groupText;
      if (!group) return;
      // The firmware already surfaces channels we hold a key for; don't store
      // a second copy of a message it delivers as a normal channel message.
      if (this.companionHoldsChannelHash(group.channelHash)) return;
      const plain = await decryptGroupTextFrame(group);
      if (!plain) return;
      await this.storeDecryptedGroupText(plain, {
        rawHex,
        snr: typeof data.snr === 'number' ? data.snr : undefined,
        rssi: typeof data.rssi === 'number' ? data.rssi : undefined,
        hopCount: typeof data.hop_count === 'number' ? data.hop_count : undefined,
        hops: Array.isArray(data.path_hops) ? (data.path_hops as string[]) : undefined,
        idPrefix: 'cmp',
      });
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] Companion GRP_TXT ingest failed: ${(err as Error).message}`);
    }
  }

  /**
   * True when this Companion already holds a channel key whose hash matches the
   * frame's — so the firmware delivers that message through the normal
   * channel-message event and the OTA decrypt path must not store it again
   * (#6159). Reads the in-memory secret cache ({@link channelSecrets}) plus the
   * always-present Public slot, so there is no DB round-trip on the packet hot
   * path. The cache is refreshed on connect and on channel changes (#5357), so
   * at worst a message added in a sub-second window is stored twice until the
   * next refresh — self-correcting, never a persistent duplicate.
   */
  private companionHoldsChannelHash(channelHashHex: string): boolean {
    const secretsHex: string[] = [Buffer.from(MESHCORE_PUBLIC_CHANNEL_SECRET).toString('hex')];
    for (const secret of this.channelSecrets.values()) {
      secretsHex.push(Buffer.from(secret).toString('hex'));
    }
    return anySecretMatchesChannelHash(channelHashHex, secretsHex);
  }

  /**
   * Store a decrypted GRP_TXT body as a channel message on this source (#5551,
   * #6159), filed under a keyed channel index derived from the secret and
   * stamped with the key's `keySourceId` / `keyChannelIdx` / `keyFingerprint`.
   * Every read path gates the row on the viewer's access to that key
   * (`utils/meshcoreKeyAccess.ts`). Shared by the Repeater RAW path and the
   * Companion OTA path; pure RX — nothing here sends.
   *
   * `idPrefix` namespaces the content-derived id per ingest kind ('rpt'
   * repeater, 'cmp' companion). The id also carries `sourceId`, so the same
   * flood heard several times on one source collapses to ONE row —
   * `insertMessage` returns false for the copies. Messages that sound like our
   * own (a sender name matching a local MeshCore node) are stored but flagged
   * `selfOrigin`, so an automation replying on a sibling companion cannot
   * re-trigger itself (#3914 feedback loop).
   */
  private async storeDecryptedGroupText(
    plain: DecryptedGroupText,
    frame: {
      rawHex: string;
      snr: number | null | undefined;
      rssi: number | null | undefined;
      hopCount: number | null | undefined;
      hops: string[] | null | undefined;
      idPrefix: string;
    },
  ): Promise<void> {
    const { rawHex, snr, rssi, hopCount, hops, idPrefix } = frame;
    await storeDecryptedChannelText(plain, {
      sourceId: this.sourceId,
      rawHex,
      buildId: (filing) =>
        frameChannelMessageId(idPrefix, this.sourceId, filing.keyFingerprint, plain.timestampSec, plain.text),
      snr,
      rssi,
      radio: { hopCount, hops },
      self: { name: this.localNode?.name ?? null, key: this.localNode?.publicKey ?? null },
      onStored: (poolMessage) => {
        this.messages.push(poolMessage);
        if (this.messages.length > MeshCoreManager.MAX_MESSAGES) {
          this.messages = this.messages.slice(-MeshCoreManager.MAX_MESSAGES);
        }
      },
      afterStored: (message, mc1Hash) => this.afterMessageStored(message, mc1Hash, Promise.resolve(true)),
    });
  }

  /** True once this connection has seen a `MESH_PACKET_LOGGING` RAW line. */
  isRepeaterPacketStreamActive(): boolean {
    return this.repeaterPacketStreamSeen;
  }

  /** The repeater's real public key from `get public.key`, or null (not a repeater / not read yet). */
  getRepeaterPublicKey(): string | null {
    return this.repeaterPublicKey;
  }

  /**
   * Handle incoming message
   */
  private handleIncomingMessage(data: string): void {
    const match = data.match(/^MSG:([a-f0-9]+):(.+)$/i);
    if (match) {
      // Same full-key resolution as the companion DM path (#6790).
      const senderKey = this.resolveContactByPrefix(match[1])?.publicKey ?? match[1];
      const message: MeshCoreMessage = {
        id: `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`,
        fromPublicKey: senderKey,
        text: match[2],
        timestamp: Date.now(),
        receivedAt: Date.now(),
        sourceId: this.sourceId,
      };
      const verdict = meshcoreMessageFilter.classify(this.sourceId, {
        fromPublicKey: senderKey,
        text: match[2],
        kind: 'dm',
      });
      if (verdict.action === 'block') return;
      const opts: ReceivedMessageOpts = {
        isDM: true,
        hopCount: null,
        route: null,
        verdict,
        mc1Hash: null,
        autoReplies: false,
        logLine: `[MeshCore] Message from ${match[1].substring(0, 8)}... (${match[2].length} chars)`,
      };
      if (isReactionText(match[2])) {
        void this.ingestPossibleReaction(message, { ...opts, parseBody: match[2], peerKey: senderKey, reactorKey: senderKey });
      } else {
        this.deliverReceivedMessage(message, opts);
      }
    }
  }

  /**
   * An ignored message (#5408) is stored but fires nothing: no auto-ack,
   * auto-responder, forwarding, automation or Virtual Node relay. The socket
   * still gets a copy flagged `filtered: 'ignore'` so an open view can
   * collapse it; the automation engine skips flagged events. The flag rides
   * the emitted copy only, never the stored row or the in-memory pool.
   */
  private emitIgnoredMessage(message: MeshCoreMessage): void {
    dataEventEmitter.emitMeshCoreMessage({ ...message, filtered: 'ignore' }, this.sourceId);
    logger.debug(`[MeshCore:${this.sourceId}] Ignored message ${message.id} (stored, not acted on)`);
  }

  /**
   * The one DB row -> API message mapping, for the connect-time load and
   * `getChannelMessages`. Carries the six reaction fields (#5759); `mc1Hash`
   * stays internal and is never copied out.
   */
  private static dbRowToMessage(dbMsg: DbMeshCoreMessage): MeshCoreMessage {
    return {
      id: dbMsg.id,
      fromPublicKey: dbMsg.fromPublicKey,
      fromName: dbMsg.fromName ?? undefined,
      toPublicKey: dbMsg.toPublicKey ?? undefined,
      text: dbMsg.text,
      timestamp: dbMsg.timestamp,
      rssi: dbMsg.rssi ?? undefined,
      snr: dbMsg.snr ?? undefined,
      sourceId: dbMsg.sourceId ?? undefined,
      // Without this a reloaded room post loses its tag and drops out of
      // the Rooms view after a restart (#5682).
      messageType: dbMsg.messageType ?? undefined,
      // The DB's createdAt IS our own observation clock — same semantic as
      // receivedAt — so historical rows order correctly too, with no migration.
      receivedAt: dbMsg.createdAt ?? undefined,
      hopCount: dbMsg.hopCount ?? null,
      routePath: dbMsg.routePath ?? null,
      scopeCode: dbMsg.scopeCode ?? null,
      scopeName: dbMsg.scopeName ?? null,
      senderTimestamp: dbMsg.senderTimestamp ?? undefined,
      senderNameOverride: dbMsg.senderNameOverride ?? undefined,
      keySourceId: dbMsg.keySourceId ?? null,
      keyChannelIdx: dbMsg.keyChannelIdx ?? null,
      keyFingerprint: dbMsg.keyFingerprint ?? null,
      reactionEmoji: dbMsg.reactionEmoji ?? null,
      reactionFormat: dbMsg.reactionFormat ?? null,
      reactionTargetHash: dbMsg.reactionTargetHash ?? null,
      reactionTargetSender: dbMsg.reactionTargetSender ?? null,
      reactionTargetId: dbMsg.reactionTargetId ?? null,
      reactionRawText: dbMsg.reactionRawText ?? null,
      observerReport: parseMeshCoreObserverReport(dbMsg.observerReport),
    };
  }

  /**
   * Add message with limit to prevent unbounded growth
   */
  private addMessage(message: MeshCoreMessage, extra?: { mc1Hash?: string | null }): Promise<boolean> {
    // The live pool and DB aggregate must share one clock: unread markers use
    // receivedAt, while channel-counts uses createdAt (#6013).
    message.receivedAt ??= Date.now();
    // A room re-sync replays posts we already hold (#6246): the DB insert is
    // insert-or-ignore, so the in-memory pool must not grow a second copy.
    // Push now (callers look the message up before the insert settles), then
    // take it back out if the insert reports the row was not new.
    const pooled = !this.messages.some((m) => m.id === message.id);
    if (pooled) {
      this.messages.push(message);
      if (this.messages.length > MeshCoreManager.MAX_MESSAGES) {
        this.messages = this.messages.slice(-MeshCoreManager.MAX_MESSAGES);
      }
    }
    // `mc1Hash` rides as a second argument, not on the message, so it can
    // never leak into an emitted event or the API (#5759).
    return databaseService.meshcore.insertMessage(
      {
        id: message.id,
        fromPublicKey: message.fromPublicKey,
        fromName: message.fromName ?? null,
        toPublicKey: message.toPublicKey ?? null,
        text: message.text,
        timestamp: message.timestamp,
        rssi: message.rssi ?? null,
        snr: message.snr ?? null,
        messageType: message.messageType ?? 'text',
        sourceId: this.sourceId,
        hopCount: message.hopCount ?? null,
        routePath: message.routePath ?? null,
        scopeCode: message.scopeCode ?? null,
        scopeName: message.scopeName ?? null,
        senderTimestamp: message.senderTimestamp ?? null,
        senderNameOverride: message.senderNameOverride ?? null,
        mc1Hash: extra?.mc1Hash ?? null,
        reactionEmoji: message.reactionEmoji ?? null,
        reactionFormat: message.reactionFormat ?? null,
        reactionTargetHash: message.reactionTargetHash ?? null,
        reactionTargetSender: message.reactionTargetSender ?? null,
        reactionTargetId: message.reactionTargetId ?? null,
        reactionRawText: message.reactionRawText ?? null,
        createdAt: message.receivedAt,
      },
      this.sourceId,
    ).then(ok => {
      const isNew = ok !== false;
      // Not a new row: drop the copy we just pooled (a DB error keeps it, so
      // a failing database never hides a live message).
      // Remove by id, not identity: the pool entry may have been replaced by
      // a patched copy meanwhile, and `pooled` means no other copy had it.
      if (!isNew && pooled) {
        const idx = this.messages.findIndex((m) => m.id === message.id);
        if (idx !== -1) this.messages.splice(idx, 1);
      }
      return isNew;
    }).catch(err => {
      logger.warn(`[MeshCore:${this.sourceId}] Failed to persist message ${message.id}: ${(err as Error).message}`);
      return false;
    });
  }

  /**
   * After an ORDINARY row is stored: resolve reactions that were waiting for
   * it, patch the in-memory pool and tell the sockets (#5759). Never throws.
   * Sends nothing and arms no timer.
   */
  private async afterMessageStored(
    message: MeshCoreMessage,
    mc1Hash: string | null,
    stored: Promise<boolean>,
  ): Promise<void> {
    try {
      if (!(await stored)) return;
      const results = await resolvePendingReactionsFor(
        this.sourceId,
        {
          id: message.id,
          fromPublicKey: message.fromPublicKey,
          toPublicKey: message.toPublicKey ?? null,
          fromName: message.fromName ?? null,
          text: message.text,
          timestamp: message.timestamp,
          senderTimestamp: message.senderTimestamp ?? null,
          mc1Hash,
          messageType: message.messageType ?? null,
        },
        { selfName: this.localNode?.name ?? null, selfKey: this.localNode?.publicKey ?? null },
      );
      if (results.length === 0) return;
      const dropped = new Set(results.filter(r => r.droppedDuplicate).map(r => r.reactionId));
      const patched = new Map(results.filter(r => !r.droppedDuplicate).map(r => [r.reactionId, r.targetId]));
      this.messages = this.messages
        .filter(m => !dropped.has(m.id))
        .map(m => (patched.has(m.id) ? { ...m, reactionTargetId: patched.get(m.id) } : m));
      emitReactionResolutions(this.sourceId, results);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] late reaction resolution failed: ${(err as Error).message}`);
    }
  }

  /**
   * The tail every received DM / channel message ran inline until #5759:
   * store, then (ignored ? flag : emit + auto-replies), then late reaction
   * resolution. `autoReplies` is false for the legacy serial `MSG:` path,
   * which never had an auto-reply tail.
   */
  private deliverReceivedMessage(message: MeshCoreMessage, o: ReceivedMessageOpts): void {
    const stored = this.addMessage(message, { mc1Hash: o.mc1Hash });
    if (o.verdict.action === 'ignore') {
      this.emitIgnoredMessage(message);
    } else {
      this.emit('message', message);
      dataEventEmitter.emitMeshCoreMessage(message, this.sourceId);
      logger.debug(o.logLine);
      if (o.autoReplies !== false && !message.selfOrigin) {
        void this.checkAutoAcknowledge(message, o.isDM, o.channelIdx, o.hopCount, o.route);
        void this.checkAutoPingThenResponder(message, o);
        void this.checkForwarding(message, o.isDM, o.channelIdx);
      }
    }
    void this.afterMessageStored(message, o.mc1Hash, stored);
  }

  /**
   * A received text that looks like a reaction (#5759). Falls back to
   * `deliverReceivedMessage` when it is not one, when inbound is off, or on
   * any error, so a message is never lost.
   *
   * A reaction row: no Auto-Responder, no Forwarding; Auto-Acknowledge only
   * when the global `meshcoreReactionsAckOnReceive` is on, and then it gets
   * the RAW text copy. The local `'message'` event also carries the raw text
   * so the Virtual Node relays the wire bytes unchanged.
   */
  private async ingestPossibleReaction(
    message: MeshCoreMessage,
    o: ReceivedMessageOpts & { parseBody: string; peerKey?: string; reactorKey: string | null },
  ): Promise<void> {
    try {
      if (!(await isReactionsInboundEnabled(this.sourceId))) return this.deliverReceivedMessage(message, o);
      const res = await resolveInboundReaction({
        sourceId: this.sourceId,
        scope: o.isDM ? 'dm' : 'channel',
        body: o.parseBody,
        channelIdx: o.channelIdx,
        peerKey: o.peerKey,
        reactorName: message.fromName ?? null,
        reactorKey: o.reactorKey,
        selfName: this.localNode?.name ?? null,
        selfKey: this.localNode?.publicKey ?? null,
        now: Date.now(),
      });
      if (res.kind === 'not_reaction') return this.deliverReceivedMessage(message, o);
      if (res.kind === 'duplicate') {
        logger.debug(`[MeshCore:${this.sourceId}] Duplicate reaction dropped (of ${res.existingId})`);
        return;
      }
      const reaction: MeshCoreMessage = { ...message, text: res.fields.reactionEmoji ?? message.text, ...res.fields };
      // No mc1Hash: a reaction is never a reaction target.
      const stored = this.addMessage(reaction);
      const { reactionFormat, reactionTargetHash } = res.fields;
      if (!res.fields.reactionTargetId && reactionFormat && reactionTargetHash) {
        void stored.then(ok => {
          if (ok) notePendingReaction(this.sourceId, { id: reaction.id, reactionFormat, reactionTargetHash });
        });
      }
      if (o.verdict.action === 'ignore') {
        this.emitIgnoredMessage(reaction);
        return;
      }
      this.emit('message', message); // RAW text copy: Virtual Node only
      dataEventEmitter.emitMeshCoreMessage(reaction, this.sourceId); // emoji copy: socket, engine gate, mention gate
      logger.debug(o.logLine);
      // Auto-Responder and Forwarding: never fired for a reaction.
      if (await databaseService.settings.getSettingAsBoolean('meshcoreReactionsAckOnReceive', false)) {
        void this.checkAutoAcknowledge(message, o.isDM, o.channelIdx, o.hopCount, o.route);
      }
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] reaction ingest failed, storing as plain message: ${(err as Error).message}`);
      this.deliverReceivedMessage(message, o);
    }
  }

  /**
   * Record one delivery-diagnostics event for a message (#4816 Phase 3).
   * Fire-and-forget: a diagnostics write must NEVER break a send/ack path, so
   * every failure — the `messageEvents` getter throwing before init, the repo's
   * own sourceId/messageId validation, or the insert itself — is swallowed and
   * logged. `recordEvent` self-dedups the at-most-once terminal event types;
   * `retry` is exempt and always inserts.
   */
  private recordMessageEvent(
    messageId: string,
    eventType: MessageEventType,
    provenance: MessageEventProvenance,
    detail?: string,
  ): void {
    try {
      databaseService.messageEvents
        .recordEvent({
          sourceId: this.sourceId,
          messageId,
          eventType,
          provenance,
          timestamp: Date.now(),
          detail: detail ?? null,
        })
        .catch((err) => {
          logger.warn(
            `[MeshCore:${this.sourceId}] Failed to record ${eventType} event for ${messageId}: ${(err as Error).message}`,
          );
        });
    } catch (err) {
      logger.warn(
        `[MeshCore:${this.sourceId}] Failed to record ${eventType} event for ${messageId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Send a command to Repeater firmware (text CLI).
   * Repeater CLI uses \r as line terminator and echoes the command back.
   * Response lines start with "  -> " prefix.
   *
   * Serialized (#5500): the CLI has no request IDs, so this queues behind any
   * command already in flight instead of writing over it. The queue survives
   * a failed command — one rejection never wedges later callers.
   *
   * `idleGapMs`: end the read once this long passes with no new line, counted
   * from the first `->` reply line. For multi-line replies with no terminator
   * (`neighbors`), so they don't always wait the full timeout.
   */
  private async sendRepeaterCommand(
    command: string,
    timeout: number = 5000,
    opts: { idleGapMs?: number; probe?: boolean; secret?: boolean } = {},
  ): Promise<string> {
    this.repeaterCliPending++;
    const run = this.repeaterCliChain.then(() => this.runRepeaterCommand(command, timeout, opts));
    this.repeaterCliChain = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      this.repeaterCliPending--;
    }
  }

  /** True while a secret CLI command is running or just finished (log redaction window). */
  private isRepeaterSecretWindow(): boolean {
    return this.repeaterSecretInFlight || Date.now() < this.repeaterSecretLingerUntil;
  }

  /**
   * Run one CLI line on the repeater's serial console and resolve with the raw
   * reply (`  -> ...`). Public seam for the structured settings service
   * (`RepeaterCliTransport`, #6255). `secret` forces log redaction; a command
   * that carries or reads a secret (`password`, `set prv.key`, `get prv.key`,
   * ...) is detected on its own as well.
   */
  async runRepeaterCli(command: string, opts: { timeout?: number; secret?: boolean } = {}): Promise<string> {
    return this.sendRepeaterCommand(command, opts.timeout ?? 5000, { secret: opts.secret });
  }

  /** True while any serial CLI command is queued or running. */
  isRepeaterCliBusy(): boolean {
    return this.repeaterCliPending > 0;
  }

  /** One serial CLI round-trip. Callers go through `sendRepeaterCommand` (the mutex). */
  private runRepeaterCommand(
    command: string,
    timeout: number,
    opts: { idleGapMs?: number; probe?: boolean; secret?: boolean },
  ): Promise<string> {
    if (!this.serialPort?.isOpen) {
      return Promise.reject(new Error('Serial port not open'));
    }
    const secret = opts.secret === true || extractCliSecret(command) !== null || isSecretReadCommand(command);
    const endSecretWindow = () => {
      if (!secret) return;
      this.repeaterSecretInFlight = false;
      this.repeaterSecretLingerUntil = Date.now() + 1000;
    };

    return new Promise((resolve, reject) => {
      const cmdId = `cmd_${++this.commandId}`;
      const lines: string[] = [];
      let echoSeen = false;
      let replySeen = false;
      let idleHandle: ReturnType<typeof setTimeout> | null = null;

      const finish = () => {
        clearTimeout(timeoutHandle);
        if (idleHandle) clearTimeout(idleHandle);
        this.pendingCommands.delete(cmdId);
        this.removeListener('serial_data', dataHandler);
        endSecretWindow();
        resolve(lines.join('\n').trim());
      };

      // Teardown path: drop the timers and the listener too, so a rejected
      // command leaves nothing behind on a link that flaps (#5563).
      const abort = (err: Error) => {
        clearTimeout(timeoutHandle);
        if (idleHandle) clearTimeout(idleHandle);
        this.removeListener('serial_data', dataHandler);
        endSecretWindow();
        reject(err);
      };

      const timeoutHandle = setTimeout(() => {
        // Resolve with whatever we have instead of rejecting on timeout,
        // since the repeater doesn't send an explicit end-of-response marker
        finish();
      }, timeout);

      const dataHandler = (data: string) => {
        // Skip the command echo
        if (!echoSeen && data.replace(/\r/g, '').trim() === command.trim()) {
          echoSeen = true;
          return;
        }

        lines.push(data);
        logger.debug(`[MeshCore] Response line: ${secret ? '[redacted]' : data}`);
        // Proof of life for the stall probe (#5563). The probe's own reply
        // does not count, or it would skip every second tick.
        if (!opts.probe && data.includes('->')) this.repeaterLastCliReplyAt = Date.now();

        // Check for response terminators
        if (isRepeaterReplyTerminator(data)) {
          finish();
          return;
        }

        if (opts.idleGapMs !== undefined) {
          if (!replySeen && data.includes('->')) replySeen = true;
          if (replySeen) {
            if (idleHandle) clearTimeout(idleHandle);
            idleHandle = setTimeout(finish, opts.idleGapMs);
          }
        }
      };

      this.pendingCommands.set(cmdId, { resolve, reject: abort, timeout: timeoutHandle });
      this.on('serial_data', dataHandler);

      if (secret) this.repeaterSecretInFlight = true;
      logger.debug(`[MeshCore] TX: ${redactCliCommand(command)}`);
      this.serialPort!.write(command + '\r');
    });
  }

  // ============ Validation Methods ============

  /**
   * Validate and sanitize serial port path
   */
  private sanitizeSerialPort(port: string): string {
    const validPatterns = [
      // Any device node or udev symlink under /dev, including the nested
      // persistent-name directories (#5172): a Proxmox LXC passthrough is
      // normally wired up as /dev/serial/by-id/usb-Seeed_Studio_XIAO_nRF52840_
      // <serial>-if00, and by-path names carry colons and dots
      // (/dev/serial/by-path/pci-0000:00:14.0-usb-0:2:1.0-port0). Every segment
      // must start with an alphanumeric, so a `.` or `..` segment can never
      // walk the path back out of /dev.
      /^\/dev\/[A-Za-z0-9][A-Za-z0-9._:+-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:+-]*)*$/,
      /^COM\d+$/i,
      /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d+$/,
    ];

    const isValid = validPatterns.some(pattern => pattern.test(port));
    if (!isValid) {
      throw new Error(`Invalid serial port format: ${port}`);
    }
    return port;
  }

  /**
   * Sanitize a device-name input.
   *
   * Strips only control characters (C0 + DEL) — this removes CR/LF/tab that
   * would break the line-based repeater serial CLI (`set name <name>`) — while
   * preserving printable Unicode such as parentheses and emoji (#3450). The
   * previous `[^a-zA-Z0-9\s\-_]` allow-list silently deleted those characters on
   * save. The result is capped to the device name field by UTF-8 byte length,
   * truncating on a code-point boundary so a multi-byte character is never split.
   */
  private sanitizeName(name: string): string {
    // Drop only control characters (C0 controls + DEL) by code point — this
    // removes CR/LF/tab that would break the line-based repeater serial CLI —
    // while preserving printable Unicode such as parentheses and emoji (#3450).
    const cleaned = Array.from(name).filter((ch) => { const c = ch.codePointAt(0); return c !== undefined && c > 0x1f && c !== 0x7f; }).join('').trim();
    const sanitized = MeshCoreManager.truncateUtf8Bytes(cleaned, MeshCoreManager.NAME_MAX_BYTES);
    if (sanitized.length === 0) {
      throw new Error('Invalid name: must not be empty');
    }
    return sanitized;
  }

  /** Max device name length, in UTF-8 bytes (MeshCore advert name field). */
  private static readonly NAME_MAX_BYTES = 32;

  /**
   * Truncate `s` so its UTF-8 encoding is at most `maxBytes`, never splitting a
   * multi-byte character. Iterates by code point (so emoji surrogate pairs and
   * astral characters stay intact).
   */
  private static truncateUtf8Bytes(s: string, maxBytes: number): string {
    if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
    let bytes = 0;
    let result = '';
    for (const ch of s) {
      const chBytes = Buffer.byteLength(ch, 'utf8');
      if (bytes + chBytes > maxBytes) break;
      bytes += chBytes;
      result += ch;
    }
    return result;
  }

  /**
   * Validate radio parameters
   */
  private validateRadioParams(freq: number, bw: number, sf: number, cr: number): void {
    if (!Number.isFinite(freq) || freq < 100 || freq > 1000) {
      throw new Error('Invalid frequency: must be between 100-1000 MHz');
    }
    if (!Number.isFinite(bw) || bw < 0 || bw > 1000) {
      throw new Error('Invalid bandwidth');
    }
    if (!Number.isInteger(sf) || sf < 5 || sf > 12) {
      throw new Error('Invalid spreading factor: must be 5-12');
    }
    if (!Number.isInteger(cr) || cr < 5 || cr > 8) {
      throw new Error('Invalid coding rate: must be 5-8');
    }
  }

  // ============ Public API Methods ============

  /**
   * Refresh local node information
   */
  async refreshLocalNode(): Promise<MeshCoreNode | null> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      this.repeaterNameAnswered = false;
      try {
        const nameResponse = await this.sendRepeaterCommand('get name');
        if (nameResponse.trim().length === 0) {
          // Nothing came back: the console is dead. Keep what we know and skip
          // the five reads behind it, each of which would wait out its own
          // timeout. connect() turns this into a failed attempt (#5563).
          logger.warn(`[MeshCore:${this.sourceId}] Repeater gave no reply to 'get name'`);
          return this.localNode;
        }
        this.repeaterNameAnswered = true;
        const radioResponse = await this.sendRepeaterCommand('get radio');
        // TX power and position (#5496). Firmware command names come from
        // CommonCLI.cpp: `get tx` (not `tx_power`), `get lat`, `get lon`, each
        // replying "> <value>". There is no preset command: the Configuration
        // page derives the preset from the radio parameters.
        const txResponse = await this.sendRepeaterCommand('get tx');
        const latResponse = await this.sendRepeaterCommand('get lat');
        const lonResponse = await this.sendRepeaterCommand('get lon');
        // The repeater's own key (#5500), for the neighbour graph's reporter.
        // Kept apart from localNode.publicKey, which stays the 'repeater'
        // placeholder that other code paths key off.
        const keyResponse = await this.sendRepeaterCommand('get public.key');
        this.repeaterPublicKey = parseRepeaterPublicKeyReply(keyResponse) ?? this.repeaterPublicKey;
        // P7a (#6254): the key came from the local CLI, no RF. The tracker
        // ignores the 'repeater' placeholder and anything not 64-hex.
        void this.observeOwnIdentity(this.repeaterPublicKey);

        logger.debug(`[MeshCore] Name response: ${safeJson(nameResponse)}`);
        logger.debug(`[MeshCore] Radio response: ${safeJson(radioResponse)}`);

        // A repeater answers `get name` through its interactive console, so the
        // reply shape varies ("  -> > Name", "  -> Name") and a console that is
        // still booting answers "Unknown command". Parse those shapes and ask
        // once more after a short pause when nothing usable came back, instead
        // of showing "Unknown Repeater" for a device that has a name.
        let repeaterName = parseRepeaterNameResponse(nameResponse);
        if (repeaterName === null) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          try {
            repeaterName = parseRepeaterNameResponse(await this.sendRepeaterCommand('get name'));
          } catch (retryError) {
            logger.debug(`[MeshCore] get name retry failed: ${(retryError as Error)?.message}`);
          }
        }
        const radioMatch = radioResponse.match(/(\d+\.?\d*),\s*(\d+\.?\d*),\s*(\d+),\s*(\d+)/);

        this.localNode = {
          publicKey: 'repeater',
          name: repeaterName ?? 'Unknown Repeater',
          advType: MeshCoreDeviceType.REPEATER,
          txPower: parseRepeaterNumber(txResponse, 'int'),
          latitude: parseRepeaterNumber(latResponse, 'float'),
          longitude: parseRepeaterNumber(lonResponse, 'float'),
          radioFreq: radioMatch ? parseFloat(radioMatch[1]) : undefined,
          radioBw: radioMatch ? parseFloat(radioMatch[2]) : undefined,
          radioSf: radioMatch ? parseInt(radioMatch[3], 10) : undefined,
          radioCr: radioMatch ? parseInt(radioMatch[4], 10) : undefined,
        };
      } catch (error) {
        logger.error('[MeshCore] Failed to get repeater info:', error);
      }
    } else {
      // Companion: use the native backend
      try {
        const response = await this.sendBridgeCommand('get_self_info', {});
        if (response.success && response.data) {
          const info = response.data;
          this.localNode = {
            publicKey: info.public_key || '',
            name: info.name || 'Unknown',
            advType: info.adv_type || MeshCoreDeviceType.COMPANION,
            txPower: info.tx_power,
            maxTxPower: info.max_tx_power,
            radioFreq: info.radio_freq,
            radioBw: info.radio_bw,
            radioSf: info.radio_sf,
            radioCr: info.radio_cr,
            latitude: info.latitude,
            longitude: info.longitude,
            advLocPolicy: info.adv_loc_policy,
            manualAddContacts: info.manual_add_contacts,
            multiAcks: typeof info.multi_acks === 'number' ? info.multi_acks : undefined,
            telemetryModeBase: parseTelemetryMode(info.telemetry_mode_base),
            telemetryModeLoc: parseTelemetryMode(info.telemetry_mode_loc),
            telemetryModeEnv: parseTelemetryMode(info.telemetry_mode_env),
          };
        }
      } catch (error) {
        logger.error('[MeshCore] Failed to get companion info:', error);
      }
    }

    return this.localNode;
  }

  /**
   * Schedule a coalesced contact-list refresh in response to a
   * `contact_path_updated` push (firmware's PUSH_CODE_PATH_UPDATED). The
   * push body carries only the affected pubkey, so we need to re-read the
   * contact record to learn the new path bytes. Multiple pushes inside
   * the {@link PATH_REFRESH_DEBOUNCE_MS} window collapse to a single
   * refreshContacts() call.
   *
   * Cleared on disconnect so a teardown can't fire a refresh against a
   * dead connection.
   */
  private schedulePathRefresh(publicKey: string): void {
    this.pathRefreshPendingKeys.add(publicKey);
    if (this.pathRefreshTimer !== null) {
      return; // already scheduled — the open window will pick this up
    }
    this.pathRefreshTimer = setTimeout(() => {
      this.pathRefreshTimer = null;
      const pending = Array.from(this.pathRefreshPendingKeys);
      this.pathRefreshPendingKeys.clear();
      // #5534: snapshot before the re-read so a changed name/position/type/
      // path on one of these live-pushed contacts can fire nodeUpdated.
      const beforeRefresh = new Map<string, MeshCoreContact | undefined>(
        pending.map((key) => {
          const c = this.contacts.get(key);
          return [key, c ? { ...c } : undefined];
        }),
      );
      logger.debug(
        `[MeshCore:${this.sourceId}] Refreshing contacts after ${pending.length} contact push(es) (path/new-node)`,
      );
      void this.refreshContacts()
        .then(() => {
          // refreshContacts() persists to DB but doesn't emit per-row
          // WS events. Emit one update per affected pubkey so the UI
          // flips the Hops/Path cells live without a full snapshot
          // reload. We only emit for pubkeys we know about post-refresh
          // — a path-update push for a contact that's since been
          // removed shouldn't manufacture a fake row.
          for (const key of pending) {
            const fresh = this.contacts.get(key);
            if (fresh) {
              // Keep an Ignore / Block entry's name snapshot current (#6512).
              meshcoreMessageFilter.noteAdvertName(this.sourceId, key, fresh.advName);
              this.emit('contacts_updated', { sourceId: this.sourceId, contact: fresh });
              dataEventEmitter.emitMeshCoreContactUpdated(fresh, this.sourceId);
              this.noteNodeTriggerChange(beforeRefresh.get(key), fresh, undefined);
            }
          }
        })
        .catch((err) => {
          logger.warn(
            `[MeshCore:${this.sourceId}] Path-refresh refreshContacts threw: ${(err as Error).message}`,
          );
        });
    }, MeshCoreManager.PATH_REFRESH_DEBOUNCE_MS);
  }

  /** Test/disconnect hook: cancel any scheduled path-refresh. */
  private clearPathRefreshTimer(): void {
    if (this.pathRefreshTimer !== null) {
      clearTimeout(this.pathRefreshTimer);
      this.pathRefreshTimer = null;
    }
    this.pathRefreshPendingKeys.clear();
  }

  /**
   * Refresh contacts list
   */
  async refreshContacts(): Promise<Map<string, MeshCoreContact>> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      return this.contacts;
    }

    try {
      const response = await this.sendBridgeCommand('get_contacts', {});
      // Only clear-and-replace when the device actually returned contacts. A
      // successful-but-empty `get_contacts` (seen as a transient read on a busy
      // companion, e.g. right after a reconnect or mid path-refresh) must NOT
      // wipe the known list — that would empty getAllNodes() down to just the
      // local node until adverts slowly refill it. Issue: MeshCore node list
      // intermittently collapses to 1 node. (DB rows survive either way; this
      // keeps the in-memory map authoritative too.)
      if (response.success && Array.isArray(response.data) && response.data.length > 0) {
        // Snapshot the previously known lastSeen per key before clearing —
        // a contact sync is a local read of the device's saved contact list,
        // not evidence a node was just heard, so a contact with no reported
        // advert time must keep whatever we already knew, not jump to now.
        const previousLastSeen = new Map(
          Array.from(this.contacts.entries(), ([key, contact]) => [key, contact.lastSeen]),
        );
        // #5578: same snapshot for the latest-advert position flag.
        const previousAdvertHadPosition = new Map(
          Array.from(this.contacts.entries(), ([key, contact]) => [key, contact.lastAdvertHadPosition]),
        );
        this.contacts.clear();
        for (const c of response.data) {
          // Skip contacts the user just removed that still linger on the
          // companion's saved-contact list — re-adding them here is exactly
          // what resurrected deleted rows before (#3878). The tombstone expires
          // (or is cleared by a live advert), so a genuine re-add still syncs.
          if (this.isContactTombstoned(c.public_key)) continue;
          // A contact frame spliced by dropped serial bytes (no checksum on
          // the companion link) decodes as a record with binary junk in the
          // name and type. Skip it: it is either a phantom key or a real key
          // whose good name it would overwrite.
          const corruptReason = isCorruptMeshCoreContactRecord(c);
          if (corruptReason) {
            logger.warn(
              `[MeshCore:${this.sourceId}] Skipping corrupt contact record ${String(c.public_key).substring(0, 16)}… (${corruptReason})`,
            );
            continue;
          }
          // Preserve the real Last Heard across reconnect (#3645) rather than
          // stamping the reconnect wall-clock, which reset every node's Last
          // Heard to "now". When the device reports no usable time, keep the
          // last value we knew about (#5341) — the forward-only guard in
          // upsertNode() can't catch "now", since it always looks like progress.
          const advertSec = typeof c.last_advert === 'number' ? c.last_advert : 0;
          // Last Heard comes from `last_mod`, NOT `last_advert` (#5339).
          // `last_advert` is the SENDER's clock: a node with no RTC boots at the
          // firmware's fixed default (2024) and one that drifted can read years
          // off either way, so it says nothing about when we heard the node.
          // `last_mod` is stamped by the COMPANION's clock whenever it hears an
          // advert, message or path from that contact (ContactInfo.h: "by OUR
          // clock"), and startDeviceTimeSync() keeps that clock on server time.
          // Clamped to now so a companion running slightly fast can't sort a
          // node ahead of one we genuinely just heard.
          // Always epoch SECONDS: meshcore.js reads it as a raw u32.
          const lastModSec = typeof c.last_mod === 'number' ? c.last_mod : 0;
          const rawLastModMs = lastModSec > 0 ? lastModSec * 1000 : undefined;
          const lastModMs = plausibleMeshCoreTimeMsOrUndefined(rawLastModMs);
          const heardMs = lastModMs !== undefined ? Math.min(lastModMs, Date.now()) : undefined;
          this.contacts.set(c.public_key, {
            publicKey: c.public_key,
            // Clip a truncated trailing multi-byte char (e.g. a half emoji the
            // sender cut at its 32-byte name limit) so it doesn't render as U+FFFD.
            advName: sanitizeMeshCoreName(c.adv_name) ?? undefined,
            name: sanitizeMeshCoreName(c.name) ?? undefined,
            rssi: c.rssi,
            snr: c.snr,
            advType: c.adv_type,
            latitude: c.latitude,
            longitude: c.longitude,
            // #5578: a device record with no coordinates (the firmware's 0/0)
            // has never had a position advert, so that is a known `false`.
            // One WITH coordinates proves nothing about the latest advert —
            // the firmware keeps the old fix — so carry what we knew.
            lastAdvertHadPosition: advertHasPosition(c.latitude, c.longitude)
              ? previousAdvertHadPosition.get(c.public_key)
              : false,
            lastAdvert: advertSec > 0 ? advertSec : undefined,
            lastSeen: heardMs ?? previousLastSeen.get(c.public_key),
            outPath: c.out_path ?? null,
            pathLen: c.path_len ?? null,
            flags: typeof c.flags === 'number' ? c.flags : undefined,
            deviceFavorite: c.favorite === true,
            // Read straight from the device's contact table (#5349).
            onDevice: true,
          });
        }
        // Mirror every contact to meshcore_nodes so stale stub rows
        // (publicKey-only seeds from setNodeTelemetryConfig) get their
        // advType backfilled on the next refresh. This is what backfills
        // existing deployments without requiring the user to retoggle
        // telemetry-retrieval — see issue #3092.
        await Promise.all(
          Array.from(this.contacts.values()).map((c) => this.persistContact(c)),
        );
        logger.debug(`[MeshCore] Refreshed ${this.contacts.size} contacts`);
        // The device list was read, so `onDevice` now reflects the radio (#5502).
        this.deviceContactsKnown = true;
        // Resolve new-node notifications that were waiting on a name (#5340).
        // Only keys already parked as genuinely new are considered, so a bulk
        // contact sync never notifies for the rest of the list.
        this.flushPendingNewNodeNotifications();
        // Sync the firmware favourite bit with MeshMonitor's local favourites
        // now that we have fresh device flags. Runs on connect (backfilling
        // existing favourites onto the device) and on every subsequent refresh.
        await this.reconcileDeviceFavorites();
      }
    } catch (error) {
      logger.error('[MeshCore] Failed to refresh contacts:', error);
    }

    return this.contacts;
  }

  /**
   * Pre-seed `this.contacts` from the persisted node list (the same DB the
   * node/map view reads) so the DM contact list isn't empty when the live
   * `get_contacts` sync degrades. Existing in-memory entries (e.g. a live
   * advert push that raced ahead) are left untouched. Companion-only — repeater
   * sources don't maintain a companion contact list. Non-fatal on DB error.
   */
  private async seedContactsFromDb(): Promise<void> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) return;
    try {
      const dbNodes = await databaseService.meshcore.getNodesBySource(this.sourceId);
      let seeded = 0;
      for (const n of dbNodes) {
        if (n.isLocalNode) continue;
        if (this.contacts.has(n.publicKey)) continue;
        this.contacts.set(n.publicKey, contactFromNodeRow(n));
        seeded++;
      }
      if (seeded > 0) {
        logger.debug(`[MeshCore:${this.sourceId}] Seeded ${seeded} contact(s) from DB`);
      }
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] seedContactsFromDb failed: ${(err as Error).message}`);
    }
  }

  /**
   * Send a text message.
   *
   * - `toPublicKey` is set → direct message to that contact.
   * - `toPublicKey` unset and `channelIdx` set → broadcast on that channel.
   * - Both unset → broadcast on channel 0 (the firmware's primary "Public" slot).
   *
   * The locally-stored copy of an outgoing channel message gets its
   * `toPublicKey` stamped with the synthesized `channel-${idx}` pseudonym so
   * the per-channel filter in the frontend can distinguish "I sent this to
   * channel 1" from "I sent this to channel 0" — both used to be indistinguishable
   * when only channel 0 was supported (issue follow-up to MeshCore channels plan).
   */
  async sendMessage(text: string, toPublicKey?: string, channelIdx?: number, scopeOverride?: string | null, autoRetryOnMiss: boolean = false): Promise<boolean> {
    this.requireTransmit();
    return (await this.sendMessageWithResult(text, toPublicKey, channelIdx, scopeOverride, autoRetryOnMiss)).ok;
  }

  /**
   * Like {@link sendMessage}, but returns the firmware-assigned `expectedAckCrc`
   * and `estTimeout` alongside the boolean. The Virtual Node bridge uses these
   * to tell a connected companion which CRC to expect in its `Sent` response and
   * to forward the later `SendConfirmed` push when the DM is acked (#3869).
   * `sendMessage` delegates here and discards the extra fields.
   */
  async sendMessageWithResult(text: string, toPublicKey?: string, channelIdx?: number, scopeOverride?: string | null, autoRetryOnMiss: boolean = false): Promise<MeshCoreSendResult> {
    if (!this.connected) {
      logger.error('[MeshCore] Not connected');
      return { ok: false };
    }

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      logger.warn('[MeshCore] Repeaters cannot send messages');
      return { ok: false };
    }

    this.requireTransmit();

    // #5379: a channel send issued during an on-device reorder waits for it
    // and follows its channel to the new slot.
    channelIdx = await this.channelIdxAfterReorder(channelIdx);

    // Serialise the scope-assert→send pair per source (#3667). The device's
    // flood scope is a single global setting; two concurrent sends with
    // different scopes must not interleave, or a message could ship under the
    // wrong region.
    //
    // `autoRetryOnMiss` (#3979) is a caller opt-in: automated senders pass it so
    // a zero-heard channel send is resent once. It is inert for DM sends and
    // when the global opt-in setting is off. This is NOT an auto-retry itself
    // (isAutoRetry=false) — that flag marks the resend leg only.
    return this.runSerialized(() => this.performScopedSend(text, toPublicKey, channelIdx, scopeOverride, false, autoRetryOnMiss));
  }

  /**
   * Normalise a per-message scope override (#3701): trim, strip a leading '#',
   * keep only letters/digits/hyphens (matching the channel/default scope
   * normalisation). The override is one-off — it is NOT persisted to the
   * channel row; the next normal send re-asserts the channel/default scope.
   *
   * Contract (#3704 review — kept unambiguous and aligned with the send route):
   *  - `undefined` OR `null` ⇒ NO override. The caller resolves the scope
   *    normally via {@link resolveScopeForSend} (channel → default → unscoped).
   *    The route collapses a JSON `null`/absent key to `undefined`, so both
   *    arrive here as "no override"; we treat them identically.
   *  - `''` or whitespace/punctuation-only ⇒ explicit UNSCOPED (returns `null`):
   *    the device flood scope is cleared for this one send.
   *  - a non-empty string ⇒ the normalised plain region name.
   *
   * Normalisation here is intentionally LENIENT (it strips invalid chars rather
   * than rejecting), unlike the persisted `POST /config/default-scope` setting
   * which returns 400. Rationale: the override is a transient one-off send, not
   * stored config, so silently sanitising is lower-risk than failing the send;
   * but we WARN when characters are dropped so the mangling isn't invisible
   * (#3704 review item 2). The send route still rejects non-string types and
   * over-length input up front, so only stray punctuation reaches this strip.
   */
  /**
   * Translate an automation's scope selection (#3833) into the `scopeOverride`
   * value `sendMessage` expects: `undefined` = inherit (channel/source default),
   * `''` = explicit unscoped, a non-empty string = a named region.
   *
   * `trigger` mode replies on the triggering message's own scope — its resolved
   * `scopeName` when known; otherwise `''` (unscoped). "Match the scope" can only
   * faithfully reproduce a scope we can name: the transport code is an HMAC keyed
   * by the region NAME, so without the name we cannot re-derive the code. Every
   * case where the region name is unavailable therefore degrades to unscoped
   * (#3998):
   *   - `scopeCode === 0`   → the trigger was confirmed unscoped.
   *   - `scopeCode == null` → scope resolution couldn't tell (no raw OTA bytes;
   *     `scopeCode`/`scopeName` are only recoverable when the packet was
   *     correlated from a preceding LogRxData event — best-effort, see
   *     meshcoreNativeBackend.ts), so a genuinely unscoped message is common here.
   *   - `scopeCode > 0` but no matching known region → the trigger WAS scoped, but
   *     to a region we can't name (e.g. a flood re-scoped by a repeater whose
   *     region isn't in our known set). We cannot reproduce it, and substituting
   *     the node's own DEFAULT scope is NOT "matching the trigger" — it floods
   *     under an unrelated region the original (unscoped) sender may not hear.
   *     Reply unscoped instead (#3998; previously inherited the default, #3887).
   */
  private static resolveAutomationScopeOverride(
    cfg: MeshCoreAutomationScopeConfig | undefined,
    triggerMsg?: MeshCoreMessage,
  ): string | null | undefined {
    switch (cfg?.scopeMode) {
      case 'unscoped':
        return '';
      case 'named':
        return (cfg.scopeName ?? '').trim() || undefined; // empty named → inherit
      case 'trigger': {
        if (!triggerMsg) return undefined; // no trigger message → inherit
        const name = (triggerMsg.scopeName ?? '').trim();
        if (name) return name; // resolved region name → match it exactly
        // No resolvable region name: confirmed unscoped (scopeCode 0), unresolvable
        // (scopeCode null), OR scoped to a region we can't name (scopeCode > 0, no
        // known match) — none can be reproduced, so reply unscoped rather than
        // substitute the node's unrelated default scope (#3998).
        return '';
      }
      default:
        return undefined; // inherit
    }
  }

  private static normalizeScopeOverride(scope: string | null | undefined): string | undefined {
    if (scope === undefined || scope === null) return undefined; // not provided → inherit
    const stripped = scope.trim().replace(/^#/, '');
    const normalized = stripped.replace(/[^0-9A-Za-z-]/g, '');
    if (normalized !== stripped) {
      logger.warn(
        `[MeshCore] Per-message scope override "${scope}" contained invalid characters; ` +
        `normalised to "${normalized || '(unscoped)'}"`,
      );
    }
    // '' is a meaningful value here: an EXPLICIT "unscoped" choice. It must stay
    // distinct from `undefined` (inherit) and from a named region so that
    // applyFloodScope can force truly-unscoped (#4932) rather than collapse it
    // to the node's default scope.
    return normalized;
  }

  /**
   * Serialise an originated send on the per-source scope lock so the global
   * device flood scope can't be changed by another send mid-flight (#3667).
   * The lock chain continues on both success and failure so one failed send
   * can't wedge the queue.
   */
  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.sendScopeLock.then(fn);
    this.sendScopeLock = task.then(() => undefined, () => undefined);
    return task;
  }

  /**
   * Assert the source default scope on the device (serialised with all other
   * sends) and then run `fn`. For flood-originating traffic that is NOT a
   * channel message — adverts, logins, telemetry/CLI/stats requests
   * (#3667 phase 2). If the scope can't be asserted, `fn` does not run and the
   * error propagates, so nothing leaves un-scoped in a `region denyf *` mesh.
   * (Zero-hop traffic like node discovery is exempt — it is never repeater-
   * forwarded, so scope is irrelevant.)
   */
  private async sendWithDefaultScope<T>(fn: () => Promise<T>): Promise<T> {
    return this.runSerialized(async () => {
      await this.applyFloodScope(await this.resolveScopeForSend());
      return fn();
    });
  }

  /**
   * Resolve the effective MeshCore region/scope for an outbound send (#3667):
   * a channel's own scope overrides the source default scope; otherwise the
   * source default applies. Returns the plain region name (no leading '#'), or
   * null when MeshMonitor has no scope configured — in which case the flood
   * scope is cleared and the node falls back to its OWN persistent default
   * region (this is "inherit", not forced-unscoped; see applyFloodScope #4932).
   */
  private async resolveScopeForSend(channelIdx?: number): Promise<string | null> {
    if (channelIdx !== undefined) {
      const channel = await databaseService.channels.getChannelById(channelIdx, this.sourceId);
      const channelScope = (channel?.scope ?? '').trim();
      if (channelScope) return channelScope;
    }
    const def = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreDefaultScope')) ?? '';
    return def.trim() || null;
  }

  /**
   * Ensure the device's global flood scope matches `region`, sending a
   * `set_flood_scope` bridge command only when it differs from the cached value.
   * Three intents (#4932):
   *   • `''`   → force truly-unscoped (public flood), overriding the node's
   *              persistent default region (`{ unscoped: true }` → v12+ command).
   *   • name   → a named region (transport key derived from it).
   *   • `null` → clear the transient override, i.e. fall back to the node's own
   *              default region.
   * On failure the cached scope is invalidated so the next send re-asserts, and
   * the error propagates.
   */
  private async applyFloodScope(region: string | null): Promise<void> {
    if (this.activeFloodScope === region) return;
    try {
      const params = region === '' ? { unscoped: true } : { region };
      const resp = await this.sendBridgeCommand('set_flood_scope', params);
      if (!resp.success) {
        throw new Error(resp.error || 'set_flood_scope failed');
      }
      this.activeFloodScope = region;
    } catch (err) {
      this.activeFloodScope = undefined;
      throw err;
    }
  }

  private async performScopedSend(
    text: string,
    toPublicKey?: string,
    channelIdx?: number,
    scopeOverride?: string | null,
    isAutoRetry: boolean = false,
    autoRetryOnMiss: boolean = false,
    /**
     * When resending an already-sent message (DM ack-timeout retry, channel
     * echo-miss retry), the caller MUST supply the ORIGINAL send's
     * `senderTimestamp` and the next `attempt` number rather than letting this
     * call mint a fresh timestamp — otherwise the retransmit reads as a brand
     * new message to the recipient (and to any repeater/companion that dedups
     * on sender+timestamp), which is exactly the duplicate-message bug in
     * #5202. Omitted for a genuinely new send, which always starts at
     * attempt 0 with a freshly stamped timestamp.
     */
    retry?: { attempt: number; senderTimestamp: number },
    /**
     * The id of the message this send repeats (#5512). A resend creates no new
     * row, so its self-echo must be credited to the ORIGINAL message — without
     * this the echo landed on a throwaway id and the bubble's heard-by never
     * updated. Used by the #3979 auto-retry and the user resend.
     */
    existingMessageId?: string,
    /**
     * Set for an outbound reaction (#5762). The stored row is the emoji with
     * the reaction fields; no ack-timeout or echo-miss retry is ever armed.
     */
    reaction?: OutboundReactionMeta,
  ): Promise<MeshCoreSendResult> {
    this.requireTransmit();
    try {
      const isChannelSend = !toPublicKey && channelIdx !== undefined;
      const attempt = retry?.attempt ?? 0;

      // Assert the effective region/scope on the device before sending (#3667).
      // DMs are scoped too, by design: MeshCore firmware applies the default
      // scope to DMs/logins/requests that flood (path unknown), so a DM in a
      // `region denyf *` mesh must carry the default scope or it is dropped.
      // When the DM has a known direct path the scope is simply inert. Setting
      // it changes the device's single global scope, but the activeFloodScope
      // cache + re-assert keeps a later channel send correct regardless.
      //
      // A per-message scope override (#3701) wins over the channel/default
      // scope for this one send only — it is NOT persisted, so the next normal
      // send re-asserts the channel/default scope. It still goes through
      // applyFloodScope inside runSerialized, so the scope-assert→send pair
      // stays atomic and the cache + re-assert invariants hold.
      const normalizedOverride = MeshCoreManager.normalizeScopeOverride(scopeOverride);
      const region = normalizedOverride !== undefined
        ? normalizedOverride
        : await this.resolveScopeForSend(isChannelSend ? channelIdx : undefined);
      await this.applyFloodScope(region);

      // Stamped here, AFTER the scope resolve/assert round-trips above, not
      // before them. Those are device calls and can take a noticeable moment;
      // stamping earlier would backdate a brand-new message by however long the
      // device took to answer. This is the point at which meshcore.js's own
      // wrapper used to stamp it, so a new send keeps exactly its previous wire
      // value. A retry ignores all of this and reuses the original (#5202).
      const senderTimestamp = retry?.senderTimestamp ?? Math.floor(Date.now() / 1000);

      // A channel message that is one MCOimg picture goes out as group data
      // when the companion has CMD_SEND_CHANNEL_DATA (#6680), as MeshCore One
      // does, so apps that cannot draw it never show the raw text. Same
      // channel, same scope (the radio floods it scoped), one packet. Older
      // radios, DMs, reactions and retries keep the text path.
      const datagram = isChannelSend && !reaction && !retry && !isAutoRetry
        ? await this.channelPictureDatagram(text)
        : null;
      // A picture that fits only as group data must not fall back to channel
      // text: the radio would cut it short (#6680). The send route checks
      // this first; this catches a radio that changed in between.
      if (
        isChannelSend && !datagram && isMcoImageCandidate(text)
        && Buffer.byteLength(text, 'utf8') > meshcoreChannelMaxBytes(this.localNode?.name)
      ) {
        logger.warn(`[MeshCore:${this.sourceId}] Picture fits only as channel data, which this radio cannot send; not sent`);
        return { ok: false };
      }

      const response = datagram
        ? await this.sendBridgeCommand('send_channel_data', {
          channel_idx: channelIdx,
          data_type: MCO_ADVANCED_DATA_TYPE,
          payload_hex: Buffer.from(datagram).toString('hex'),
        })
        : await this.sendBridgeCommand('send_message', {
          text,
          to: toPublicKey || null,
          channel_idx: isChannelSend ? channelIdx : undefined,
          // Explicit attempt/timestamp (#5202) — see the `retry` param doc above.
          attempt,
          sender_timestamp: senderTimestamp,
        });

      if (response.success) {
        const ackCrc: number | null = response.data?.expectedAckCrc ?? null;
        const estTimeout: number | null = response.data?.estTimeout ?? null;
        logger.debug(`[MeshCore] Message sent (${text.length} chars) (ackCrc=${ackCrc}, estTimeout=${estTimeout})`);

        const sentToPublicKey = isChannelSend
          ? MeshCoreManager.channelPublicKey(channelIdx!)
          : (toPublicKey || undefined);

        const msgId = `sent-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
        const sentMessage: MeshCoreMessage = {
          id: msgId,
          fromPublicKey: this.localNode?.publicKey || 'local',
          // Stamp our own display name so the Unified Messages feed labels
          // self-sent messages by name instead of falling back to the raw
          // public key (#4194). Received channel messages carry the sender
          // name inline via the "Name: " body prefix; our own sends have no
          // such prefix, so without this `fromName` the unified `senderLabel`
          // has nothing but `fromNodeId` (the full pubkey) to show.
          fromName: this.localNode?.name ?? undefined,
          toPublicKey: sentToPublicKey,
          text: text,
          timestamp: Date.now(),
          receivedAt: Date.now(),
          sourceId: this.sourceId,
          expectedAckCrc: ackCrc ?? undefined,
          estTimeout: estTimeout ?? undefined,
          // A DM the radio gave an ack CRC for is awaiting that ack (#5682).
          deliveryStatus: !isChannelSend && ackCrc != null && estTimeout != null ? 'sent' : undefined,
          // Record the region/scope this message was actually sent with (#3814)
          // so the UI can display it on the sent message — useful for diagnosing
          // why a scoped message may not have been received. `region` is the
          // resolved region NAME (channel scope / source default / per-message
          // override) or null when unscoped. We only set `scopeName`; the exact
          // numeric transport code is a payload-dependent HMAC that can't be
          // reconstructed post-send, and the UI gates the scope row on
          // `scopeName` presence (no magic-number sentinel needed). A normal
          // unscoped send leaves `scopeName` null, so it shows no scope row.
          // `region` is '' for an explicit-unscoped send (#4932) — coalesce that
          // (and null) to null so unscoped shows no scope row.
          scopeName: region || null,
          // Kept on channel sends for a user resend (#5512) and, since #5759,
          // on DMs too: it is the MC1 reaction hash input. Only a channel
          // send is resendable (`withResendInfo` and the resend guard).
          // A picture datagram has no wire timestamp, so it has none here:
          // that keeps it out of MC1 reactions (#6680). A resend rebuilds the
          // datagram from the text (#6698, `isChannelDatagramSend`).
          senderTimestamp: datagram ? undefined : senderTimestamp,
        };
        // An auto-retry resend (#3977) must NOT create a second message row or
        // re-emit a `message` event — that would produce a duplicate bubble in
        // the UI and a duplicate DB row. The retry reuses the ORIGINAL message;
        // `handleDmAckTimeout` updates that message's tracked ack CRC instead.
        if (!isAutoRetry && reaction) {
          // Outbound reaction (#5762): stored as the emoji with the reaction
          // fields, never as a reaction target (no mc1Hash), with no ack
          // fields so the client starts no delivery timer.
          sentMessage.text = reaction.emoji;
          sentMessage.reactionEmoji = reaction.emoji;
          sentMessage.reactionFormat = reaction.format;
          sentMessage.reactionTargetHash = reaction.targetHash;
          sentMessage.reactionTargetSender = reaction.targetSender;
          sentMessage.reactionTargetId = reaction.targetId;
          sentMessage.reactionRawText = text;
          sentMessage.expectedAckCrc = undefined;
          sentMessage.estTimeout = undefined;
          sentMessage.deliveryStatus = undefined;
          // Insert is awaited so the dedupe read of the next send sees it.
          await this.addMessage(sentMessage);
          this.emit('message', { ...sentMessage, text }); // raw wire copy: Virtual Node only
          dataEventEmitter.emitMeshCoreMessage(sentMessage, this.sourceId);
        } else if (!isAutoRetry) {
          const mc1Hash = datagram
            ? null
            : isChannelSend
              ? mc1HashForOwnChannelText(text, senderTimestamp)
              : mc1HashForDm(text, senderTimestamp);
          const storedSent = this.addMessage(sentMessage, { mc1Hash });
          void this.afterMessageStored(sentMessage, mc1Hash, storedSent);
          this.emit('message', sentMessage);
          dataEventEmitter.emitMeshCoreMessage(sentMessage, this.sourceId);

          // Delivery-diagnostics timeline (#4816 Phase 3): this branch is the
          // one place we know a row is our OWN outgoing send (received traffic
          // never reaches here, and auto-retry resends are excluded above), so
          // it is the correct seam for `submitted`. provenance 'observed'.
          this.recordMessageEvent(msgId, 'submitted', 'observed');

          // Arm the DM ack-timeout retry state machine for the first attempt
          // (#3977). Not for channel sends (unacked). Subsequent attempts are
          // armed directly by `handleDmAckTimeout`, not here.
          if (!isChannelSend && toPublicKey && ackCrc != null && estTimeout != null) {
            this.scheduleDmAckTimeout(
              ackCrc,
              msgId,
              toPublicKey,
              text,
              estTimeout,
              MeshCoreManager.DM_SAME_PATH_RETRIES,
              MeshCoreManager.DM_FLOOD_RETRIES,
              senderTimestamp,
              attempt,
            );
          }
        }

        // Register this send for self-echo correlation: a nearby repeater that
        // re-floods our packet is heard back as an inbound OTA packet within
        // HEARD_WINDOW_MS, naming the relaying repeaters in its path.
        if (datagram) {
          // A picture datagram (#6680) echoes as GRP_DATA; it is matched by
          // the datagram bytes (#6698). Auto Resend (#6240) goes through
          // resendChannelMessage, which resends it as group data. The #3979
          // echo-miss retry is text-only and stays unarmed.
          this.registerPendingChannelSend(msgId, channelIdx!, text, {
            datagramHex: Buffer.from(datagram).toString('hex'),
          });
          void this.followChannelSendInCoreScope(msgId, channelIdx!, { datagramHex: Buffer.from(datagram).toString('hex') }, false);
          // An echo too big for the RX log can never be heard, so Auto
          // Resend would always fire: don't arm it. Manual Resend stays.
          if (!isAutoRetry && this.isOwnChannelEchoObservable(text, region !== '', datagram.length)) {
            void this.maybeArmAutoResend(msgId, sentToPublicKey!);
          }
        } else if (isChannelSend) {
          // Channel send (#3700): matched by decrypting the GRP_TXT echo.
          this.registerPendingChannelSend(existingMessageId ?? msgId, channelIdx!, text);
          if (!reaction) {
            void this.followChannelSendInCoreScope(
              existingMessageId ?? msgId, channelIdx!, { text, senderTimestamp }, existingMessageId !== undefined,
            );
          }

          // Arm the automated channel-send auto-retry (#3979 Part 2) when the
          // caller opted in AND this is not itself a resend. Gated on the global
          // opt-in setting (default off). A resend (isAutoRetry=true) is
          // re-registered above for echo correlation but never re-armed, so at
          // most ONE retry ever fires per logical send.
          // Neither automatic resend is armed when the echo is too big for
          // the RX log (#6698): it could never be heard, so it would always fire.
          const echoObservable = this.isOwnChannelEchoObservable(text, region !== '');
          if (autoRetryOnMiss && !isAutoRetry && !reaction && echoObservable) {
            await this.maybeArmChannelRetry(msgId, text, channelIdx!, scopeOverride, senderTimestamp);
          }
          if (!isAutoRetry && !reaction && echoObservable) void this.maybeArmAutoResend(msgId, sentToPublicKey!);
        } else if (toPublicKey && !reaction) {
          // DM send (#6194): the heard-by signal is additive to and independent
          // of the DM ACK machine. We can't decrypt the echo, so correlateDmEcho
          // matches on the 1-byte src/dest hash prefixes + window. A reaction is
          // excluded — it shows no heard-by bubble. Registered under
          // `existingMessageId ?? msgId` so a resend's echo credits the original
          // row (like the channel path).
          this.registerPendingDmSend(existingMessageId ?? msgId, toPublicKey, senderTimestamp, text);
          if (!isAutoRetry) void this.maybeArmAutoResend(msgId, toPublicKey);
        }

        return {
          ok: true,
          expectedAckCrc: ackCrc ?? undefined,
          estTimeout: estTimeout ?? undefined,
          senderTimestamp,
          message: isAutoRetry ? undefined : sentMessage,
        };
      } else {
        logger.error('[MeshCore] Send failed:', response.error);
        return { ok: false };
      }
    } catch (error) {
      logger.error('[MeshCore] Failed to send message:', error);
      return { ok: false };
    }
  }

  /**
   * Send a channel message under an override sender name (#6282), as a raw
   * `CMD_SEND_RAW_PACKET` frame built here. The caller has already passed the
   * per-source allowlist (`checkSenderName`); the manager re-checks nothing
   * about permissions, only what the radio and channel allow.
   *
   * Differences from a normal send, all handled in
   * {@link performRawChannelSend}: scope is computed here (the radio's own
   * scope state is ignored and `applyFloodScope` is never called), the radio's
   * own copy of the packet is suppressed, and a resend goes out raw again.
   * Throws {@link MeshCoreSenderNameError} for a refusal and `TxDisabledError`
   * in receive-only mode. No auto-retry is ever armed.
   */
  async sendChannelMessageAs(
    text: string,
    channelIdx: number,
    senderName: string,
    scopeOverride?: string | null,
  ): Promise<MeshCoreSendResult> {
    this.requireTransmit();
    if (!this.connected || this.deviceType === MeshCoreDeviceType.REPEATER) {
      throw new MeshCoreSenderNameError('SOURCE_NOT_CONNECTED', 'Source is not connected to a companion radio');
    }
    const idx = (await this.channelIdxAfterReorder(channelIdx)) ?? channelIdx;
    return this.runSerialized(() =>
      this.performRawChannelSend({ text, channelIdx: idx, senderName, scopeOverride }),
    );
  }

  /**
   * Body of a raw override send. Call inside {@link runSerialized}. With
   * `resend` set it stores no row and emits nothing: it re-sends the stored
   * message with its ORIGINAL timestamp, so the payload (and its hash) is
   * byte for byte the same and repeaters that already relayed it drop the copy.
   */
  private async performRawChannelSend(o: {
    text: string;
    channelIdx: number;
    senderName: string;
    scopeOverride?: string | null;
    resend?: { senderTimestamp: number; messageId: string };
  }): Promise<MeshCoreSendResult> {
    this.requireTransmit();
    const { text, channelIdx, senderName } = o;

    // Secret first: no point asking the radio anything without it.
    const secret = await this.loadChannelSecret(channelIdx);
    if (!secret) {
      throw new MeshCoreSenderNameError('CHANNEL_KEY_UNAVAILABLE', 'The channel key is not available for this source');
    }

    // One local read gives client-repeat state and the path hash mode.
    const info = await this.deviceQuery();
    if (info?.repeat === true) {
      // With client repeat on, the radio would also re-transmit its own raw packet.
      throw new MeshCoreSenderNameError(
        'CLIENT_REPEAT_ON',
        'Sender name override is not available while client repeat is on for this companion',
      );
    }
    let pathHashMode = info?.pathHashMode;
    if (typeof pathHashMode !== 'number') {
      logger.warn(`[MeshCore:${this.sourceId}] path_hash_mode unknown; raw send uses 1-byte hashes (mode 0)`);
      pathHashMode = 0;
    }

    // Mirror sendFloodScoped: '' = unscoped, a name = that region, null = the
    // node's own persistent default region (or unscoped when it has none).
    const normalizedOverride = MeshCoreManager.normalizeScopeOverride(o.scopeOverride);
    const region = normalizedOverride !== undefined
      ? normalizedOverride
      : await this.resolveScopeForSend(channelIdx);
    let transportKey: Buffer | null = null;
    if (region) {
      transportKey = scopeTransportKey(region);
    } else if (region === null) {
      const def = await this.sendBridgeCommand('get_default_flood_scope', {});
      if (!def.success) {
        throw new MeshCoreSenderNameError('SEND_FAILED', 'Could not read the node default flood scope');
      }
      const keyHex = def.data?.default?.key_hex;
      if (typeof keyHex === 'string' && /^[0-9a-f]{32}$/i.test(keyHex)) transportKey = Buffer.from(keyHex, 'hex');
    }

    // Stamped after the device round-trips above, as in performScopedSend.
    const ts = o.resend?.senderTimestamp ?? Math.floor(Date.now() / 1000);
    let built;
    try {
      built = buildRawGroupTextFrame({ secret, senderName, text, ts, pathHashMode, transportKey });
    } catch (err) {
      if (err instanceof RawFrameTooLargeError) {
        throw new MeshCoreSenderNameError('TEXT_TOO_LONG', 'The message is too long to send under this sender name');
      }
      throw err;
    }

    const resp = await this.sendBridgeCommand('send_raw_packet', { frame_hex: built.frame.toString('hex') });
    if (!resp.success) {
      const code = resp.data?.error_code as string | undefined;
      if (code === 'FIRMWARE_UNSUPPORTED' || code === 'TABLE_FULL' || code === 'ILLEGAL_ARG') {
        throw new MeshCoreSenderNameError(code, resp.error || 'Raw packet send failed');
      }
      throw new MeshCoreSenderNameError('SEND_FAILED', resp.error || 'Raw packet send failed');
    }

    // The radio's copy of this very packet must not be treated as a new message.
    this.registerOwnRawEcho(ts, built.wireText);
    noteSenderNameOverride(senderName);

    if (o.resend) {
      this.registerPendingChannelSend(o.resend.messageId, channelIdx, text, {
        payloadHex: built.payloadHex,
        senderName,
      });
      void this.followChannelSendInCoreScope(o.resend.messageId, channelIdx, { payloadHex: built.payloadHex }, true);
      return { ok: true, senderTimestamp: ts };
    }

    const msgId = `sent-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
    const sentMessage: MeshCoreMessage = {
      id: msgId,
      fromPublicKey: this.localNode?.publicKey || 'local',
      fromName: senderName,
      toPublicKey: MeshCoreManager.channelPublicKey(channelIdx),
      text,
      timestamp: Date.now(),
      receivedAt: Date.now(),
      sourceId: this.sourceId,
      scopeName: region || null,
      senderTimestamp: ts,
      senderNameOverride: senderName,
    };
    const mc1Hash = mc1HashForChannelWire(built.wireText, ts);
    const storedSent = this.addMessage(sentMessage, { mc1Hash });
    void this.afterMessageStored(sentMessage, mc1Hash, storedSent);
    this.emit('message', sentMessage);
    dataEventEmitter.emitMeshCoreMessage(sentMessage, this.sourceId);
    this.recordMessageEvent(msgId, 'submitted', 'observed');
    this.registerPendingChannelSend(msgId, channelIdx, text, { payloadHex: built.payloadHex, senderName });
    void this.followChannelSendInCoreScope(msgId, channelIdx, { payloadHex: built.payloadHex }, false);
    void this.maybeArmAutoResend(msgId, sentMessage.toPublicKey!);
    logger.debug(`[MeshCore:${this.sourceId}] Raw channel send as override name (${built.wireText.length} chars)`);
    return { ok: true, senderTimestamp: ts, message: sentMessage };
  }

  /**
   * Margin applied to the firmware's `estTimeout` before a DM send is treated
   * as missed (#3977). Absorbs normal jitter; not itself a protocol constant.
   */
  private static readonly DM_ACK_TIMEOUT_MARGIN = 1.2;

  /**
   * Number of DM resends on the *current cached path* before falling back to
   * flood (#3977). Matches the official MeshCore app / firmware default
   * documented in MeshCore FAQ §5.3 ("the message will fail after 3 retries,
   * and the app will reset the path and send the message as flood on the last
   * retry"): 2 same-path retries + {@link DM_FLOOD_RETRIES} flood retry = 3
   * retries total (≈4 transmissions including the initial send).
   */
  private static readonly DM_SAME_PATH_RETRIES = 2;

  /**
   * Number of flood (reset-path) DM resends after the same-path retries are
   * exhausted (#3977). Per MeshCore FAQ §5.3 the app floods on the last retry
   * only, so the default is 1. The flood carries the source's default scope
   * (see {@link performScopedSend}); the recipient's ACK teaches the new path,
   * which the firmware auto-persists via the `contact_path_updated` push.
   */
  private static readonly DM_FLOOD_RETRIES = 1;

  /**
   * Arm (or re-arm) the ack-timeout retry timer for an in-flight DM attempt
   * (#3977). `ackCrc` is the firmware's expected-ack CRC for *this* attempt and
   * `estTimeout` its own timeout estimate; `samePathRetriesLeft` /
   * `floodRetriesLeft` carry the remaining budget forward across attempts.
   * Cleared early by the `send_confirmed` handler when the ack arrives, and in
   * bulk on disconnect. If an entry already exists for this `ackCrc` (the
   * firmware's CRC space is only 16 bits, so a collision between two in-flight
   * DMs is unlikely but possible) its timer is cancelled first so it can't fire
   * later with the wrong pending state.
   */
  private scheduleDmAckTimeout(
    ackCrc: number,
    messageId: string,
    toPublicKey: string,
    text: string,
    estTimeout: number,
    samePathRetriesLeft: number,
    floodRetriesLeft: number,
    senderTimestamp: number,
    attempt: number,
  ): void {
    const existing = this.pendingDmRetries.get(ackCrc);
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      void this.handleDmAckTimeout(ackCrc);
    }, Math.round(estTimeout * MeshCoreManager.DM_ACK_TIMEOUT_MARGIN));
    this.pendingDmRetries.set(ackCrc, {
      messageId,
      toPublicKey,
      text,
      samePathRetriesLeft,
      floodRetriesLeft,
      timer,
      senderTimestamp,
      attempt,
    });
    this.recordDmPathAttempt(ackCrc, messageId, toPublicKey, attempt);
  }

  /** Path-attempt log retention (#6634), same window as the trace logs. */
  private static readonly DM_PATH_ATTEMPT_RETENTION_MS = 90 * 24 * 60 * 60_000;

  /**
   * Log the route this DM attempt used (#6634): the contact's cached out path
   * at send time, or a flood when it has none. The #3977 flood retry resets
   * the path before it resends, so that attempt reads back as a flood here.
   * Never throws; the log is best-effort and must not affect delivery.
   */
  private recordDmPathAttempt(ackCrc: number, messageId: string, toPublicKey: string, attempt: number): void {
    const now = Date.now();
    // Auto Ping drops its pending entry without a timeout, so an unacked ping
    // never settles; drop map entries older than any ack could be.
    for (const [crc, e] of this.dmPathAttemptsByCrc) {
      if (now - e.armedAt > 10 * 60_000) this.dmPathAttemptsByCrc.delete(crc);
    }
    const contact = this.contacts.get(toPublicKey) ?? this.contacts.get(toPublicKey.toLowerCase());
    let pathHex: string | null = null;
    let hashBytes: number | null = null;
    if (contact && contact.pathLen != null && contact.pathLen >= 0) {
      pathHex = contact.pathLen === 0 ? '' : (contact.outPath ?? null);
      if (pathHex) {
        const hops = parsePathHops(pathHex);
        hashBytes = hops.length > 0 ? pathHashBytesOf(hops) : null;
        if (hashBytes == null) pathHex = null;
      }
    }
    let insert: Promise<void>;
    try {
      insert = databaseService.meshcoreDmPathAttempts
        .insertPending({ sourceId: this.sourceId, messageId, contactPublicKey: toPublicKey, attempt, pathHex, hashBytes, sentAt: now })
        .catch((err) => logger.debug(`[MeshCore:${this.sourceId}] DM path attempt log write failed:`, err));
      if (now - this.dmPathAttemptsLastPrune > 24 * 60 * 60_000) {
        this.dmPathAttemptsLastPrune = now;
        void databaseService.meshcoreDmPathAttempts
          .deleteOlderThan(this.sourceId, now - MeshCoreManager.DM_PATH_ATTEMPT_RETENTION_MS)
          .catch(() => { /* best-effort */ });
      }
    } catch (err) {
      // Database not ready (startup, tests): skip the log, never the send.
      logger.debug(`[MeshCore:${this.sourceId}] DM path attempt log unavailable:`, err);
      return;
    }
    this.dmPathAttemptsByCrc.set(ackCrc, { messageId, attempt, armedAt: now, insert });
  }

  /** Settle the logged attempt for `ackCrc` (#6634). Never throws. */
  private settleDmPathAttempt(ackCrc: number, outcome: 'delivered' | 'timeout'): void {
    const entry = this.dmPathAttemptsByCrc.get(ackCrc);
    if (!entry) return;
    this.dmPathAttemptsByCrc.delete(ackCrc);
    void entry.insert
      .then(() => databaseService.meshcoreDmPathAttempts.resolve(this.sourceId, entry.messageId, entry.attempt, outcome, Date.now()))
      .catch((err) => logger.debug(`[MeshCore:${this.sourceId}] DM path attempt settle failed:`, err));
  }

  /**
   * No ack arrived for a DM attempt within its estimated timeout (#3977).
   * Drives the official MeshCore retry cadence (FAQ §5.3):
   *   1. While same-path retries remain → resend on the current cached path.
   *   2. Once those exhaust, while flood retries remain → reset the cached path
   *      (same effect as the manual "Reset Path" button) and resend via flood
   *      with the default scope, letting the ACK teach a fresh path.
   *   3. When all retries are exhausted → mark the message failed.
   *
   * The resend reuses the ORIGINAL message (no new bubble / DB row): on success
   * the original message's tracked ack CRC is updated and the retry timer is
   * re-armed against the new CRC. The reset+resend pair runs inside
   * `runSerialized` (the same per-source lock `sendMessageWithResult` uses) so
   * it can't interleave with a concurrent user-initiated send's
   * scope-assert→send pair (#3667). `performScopedSend` is called directly
   * (already serialized by this call) with `isAutoRetry=true` so it neither
   * creates a new message nor re-arms the timer itself.
   */
  private async handleDmAckTimeout(ackCrc: number): Promise<void> {
    // Receive-only (#4547): first statement, before any pending-map bookkeeping
    // or the guarded resetContactPath()/performScopedSend() primitives below.
    if (!this.canTransmit()) {
      logger.debug(`⏭️ [MeshCore:${this.sourceId}] DM ack retry: Skipping - receive-only mode`);
      return;
    }
    const pending = this.pendingDmRetries.get(ackCrc);
    if (!pending) return; // already acked (or manager torn down) — nothing to do
    this.pendingDmRetries.delete(ackCrc);
    this.settleDmPathAttempt(ackCrc, 'timeout');

    if (!this.connected) {
      this.failDmDelivery(pending.messageId, ackCrc);
      return;
    }

    const useFlood = pending.samePathRetriesLeft <= 0;
    if (useFlood && pending.floodRetriesLeft <= 0) {
      // All same-path and flood retries exhausted — give up.
      logger.debug(
        `[MeshCore:${this.sourceId}] DM to ${pending.toPublicKey.substring(0, 16)}… still unacked after ` +
        `all retries; marking failed`,
      );
      this.failDmDelivery(pending.messageId, ackCrc);
      return;
    }

    logger.debug(
      `[MeshCore:${this.sourceId}] No ack for DM to ${pending.toPublicKey.substring(0, 16)}… within timeout; ` +
      `retrying via ${useFlood ? 'flood (reset path)' : 'current path'} ` +
      `(samePathLeft=${pending.samePathRetriesLeft}, floodLeft=${pending.floodRetriesLeft})`,
    );

    await this.runSerialized(async () => {
      if (!this.connected) {
        this.failDmDelivery(pending.messageId, ackCrc);
        return;
      }
      if (useFlood) {
        const reset = await this.resetContactPath(pending.toPublicKey);
        if (!reset) {
          // Can't clear the path → can't flood; nothing more to try.
          this.failDmDelivery(pending.messageId, ackCrc);
          return;
        }
      }
      const result = await this.performScopedSend(
        pending.text,
        pending.toPublicKey,
        undefined,
        undefined,
        true,
        false,
        // Reuse the ORIGINAL senderTimestamp with an incrementing attempt
        // (#5202) — see the `retry` param doc on performScopedSend.
        { attempt: pending.attempt + 1, senderTimestamp: pending.senderTimestamp },
      );
      if (!result.ok || result.expectedAckCrc == null || result.estTimeout == null) {
        this.failDmDelivery(pending.messageId, ackCrc);
        return;
      }
      // Re-point tracking to this attempt's CRC and update the single bubble.
      this.updateDmAttempt(pending.messageId, ackCrc, result.expectedAckCrc, result.estTimeout);

      // Delivery-diagnostics timeline (#4816 Phase 3): a resend just went out on
      // the existing, hard-bounded #3977 cadence. `retry` is non-terminal so it
      // always inserts; attempt# derived from the remaining same-path/flood
      // budget (initial send is attempt 1). provenance 'observed'.
      const dmAttempt =
        MeshCoreManager.DM_SAME_PATH_RETRIES +
        MeshCoreManager.DM_FLOOD_RETRIES -
        (pending.samePathRetriesLeft + pending.floodRetriesLeft) +
        2;
      this.recordMessageEvent(pending.messageId, 'retry', 'observed', JSON.stringify({ attempt: dmAttempt }));
      this.scheduleDmAckTimeout(
        result.expectedAckCrc,
        pending.messageId,
        pending.toPublicKey,
        pending.text,
        result.estTimeout,
        useFlood ? pending.samePathRetriesLeft : pending.samePathRetriesLeft - 1,
        useFlood ? pending.floodRetriesLeft - 1 : pending.floodRetriesLeft,
        pending.senderTimestamp,
        pending.attempt + 1,
      );
    });
  }

  /**
   * A DM retry attempt was sent (#3977). Update the ORIGINAL message so the UI
   * keeps a single bubble that now tracks the new attempt's ack CRC — a later
   * `send_confirmed` for `newAckCrc` flips it to `delivered`, and the frontend
   * re-arms its own per-message fail timer against the new CRC (clearing the
   * previous one). Keeps the in-memory copy's CRC in sync too, so a reconnect
   * snapshot / a `send_confirmed` correlates against the current attempt.
   */
  private updateDmAttempt(
    messageId: string,
    previousAckCrc: number,
    newAckCrc: number,
    newEstTimeout: number,
  ): void {
    const msg = this.messages.find((m) => m.id === messageId);
    if (msg) {
      msg.expectedAckCrc = newAckCrc;
      msg.estTimeout = newEstTimeout;
      msg.deliveryStatus = 'sent';
    }
    dataEventEmitter.emitMeshCoreMessageUpdated(
      {
        id: messageId,
        previousAckCrc,
        expectedAckCrc: newAckCrc,
        estTimeout: newEstTimeout,
        deliveryStatus: 'sent',
      },
      this.sourceId,
    );
  }

  /**
   * All DM retries for a message are exhausted (or the send couldn't be made) —
   * mark it failed in the UI (#3977). Clears the frontend's fail timer for the
   * last attempt's CRC so the single bubble settles on `failed` deterministically
   * rather than relying on that timer to eventually fire.
   */
  private failDmDelivery(messageId: string, lastAckCrc: number): void {
    // Delivery-diagnostics timeline (#4816 Phase 3): every terminal give-up path
    // in the #3977 cadence funnels here, so this is the single MeshCore DM
    // failure seam. `timeout` is terminal (self-deduped to one row even though
    // several give-up branches call this). provenance 'inferred' — we never got
    // an ack, we concluded failure ourselves.
    this.recordMessageEvent(messageId, 'timeout', 'inferred');
    this.setDeliveryStatus(messageId, 'failed');
    dataEventEmitter.emitMeshCoreMessageUpdated(
      { id: messageId, previousAckCrc: lastAckCrc, deliveryStatus: 'failed' },
      this.sourceId,
    );
  }

  /**
   * Set (or clear) the ack state on the in-memory copy of one of our sends
   * (#5682), so `/messages` and `/snapshot` serve the same state the live
   * socket events gave. Before this the state lived only in the browser and a
   * refetch wiped it.
   */
  private setDeliveryStatus(
    messageId: string,
    status: MeshCoreMessage['deliveryStatus'],
    roundTripMs?: number,
  ): void {
    const msg = this.messages.find(m => m.id === messageId);
    if (!msg) return;
    msg.deliveryStatus = status;
    if (roundTripMs != null) msg.roundTripMs = roundTripMs;
  }

  /**
   * The radio pushed `SendConfirmed` for `ackCode` (#5682). Settle whichever of
   * our sends it belongs to as delivered:
   *  - a DM still in its retry cadence (`dmMessageId`, already recorded by the
   *    caller),
   *  - a room post awaiting its ack,
   *  - or a send whose timer already gave up: a late ack is still an ack, and
   *    the browser already flips such a message by CRC, so the stored state
   *    must agree after a reload.
   */
  private noteSendConfirmed(ackCode: unknown, roundTripMs: unknown, dmMessageId?: string): void {
    if (typeof ackCode !== 'number') return;
    const rtt = typeof roundTripMs === 'number' ? roundTripMs : undefined;
    let messageId = dmMessageId;
    // The caller already recorded the event for a DM still in its cadence.
    const recorded = dmMessageId !== undefined;

    // Not a DM in its cadence: a room post awaiting this CRC? Its `delivered`
    // event is recorded once, below (the caller records only for a DM).
    const room = this.pendingRoomPostAcks.get(ackCode);
    if (!messageId && room) {
      clearTimeout(room.timer);
      this.pendingRoomPostAcks.delete(ackCode);
      messageId = room.messageId;
    }
    if (!messageId) {
      // Late ack. 0 is the firmware's "no ack expected", never a real CRC.
      if (ackCode === 0) return;
      for (let i = this.messages.length - 1; i >= 0; i--) {
        const m = this.messages[i];
        if (m.expectedAckCrc === ackCode) {
          if (m.deliveryStatus !== 'delivered') messageId = m.id;
          break;
        }
      }
    }
    if (!messageId) return;
    if (!recorded) {
      this.recordMessageEvent(
        messageId,
        'delivered',
        'reported',
        rtt != null ? JSON.stringify({ roundTripMs: rtt }) : undefined,
      );
    }
    this.setDeliveryStatus(messageId, 'delivered', rtt);
  }

  /**
   * Fold the persisted ack outcome into messages loaded from the database
   * (#5682): a `delivered` event wins over a `timeout` (an ack is proof, a
   * timeout is only our own conclusion). A send with neither stays unset: its
   * ack tracking did not survive, so all that is known is that the radio
   * accepted it. Two batched queries. Never throws.
   */
  private async withDeliveryState(messages: MeshCoreMessage[]): Promise<MeshCoreMessage[]> {
    // "Direct" rows, ours or not: our own key may not be known this early in
    // connect(). A received DM or room post has no events, so it reads back
    // nothing and keeps no state.
    const ids = messages
      .filter(m =>
        !!m.toPublicKey &&
        !m.toPublicKey.startsWith('channel-') &&
        !m.fromPublicKey.startsWith('channel-'))
      .map(m => m.id);
    if (ids.length === 0) return messages;
    try {
      const [delivered, timedOut] = await Promise.all([
        databaseService.messageEvents.getEventsForMessages(this.sourceId, ids, 'delivered'),
        databaseService.messageEvents.getEventsForMessages(this.sourceId, ids, 'timeout'),
      ]);
      if (delivered.length === 0 && timedOut.length === 0) return messages;
      const state = new Map<string, { deliveryStatus: 'delivered' | 'failed'; roundTripMs?: number }>();
      for (const e of timedOut) state.set(e.messageId, { deliveryStatus: 'failed' });
      for (const e of delivered) {
        let roundTripMs: number | undefined;
        if (e.detail) {
          try {
            const parsed = JSON.parse(e.detail) as { roundTripMs?: unknown };
            if (typeof parsed?.roundTripMs === 'number') roundTripMs = parsed.roundTripMs;
          } catch {
            // Malformed detail: still delivered, round trip unknown.
          }
        }
        state.set(e.messageId, { deliveryStatus: 'delivered', roundTripMs });
      }
      return messages.map(m => {
        const s = state.get(m.id);
        return s ? { ...m, ...s } : m;
      });
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] delivery-state read failed: ${(err as Error).message}`);
      return messages;
    }
  }

  /**
   * Arm the automated channel-send auto-retry timer for a just-sent channel
   * message (#3979 Part 2), IFF the global opt-in setting is enabled. Reads the
   * setting here (not at the call site) so the check is co-located with the
   * arming and stays consistent across all automated senders. One entry per
   * outgoing message id; a 30s timer that, on fire, resends once only when zero
   * repeaters were heard.
   */
  private async maybeArmChannelRetry(
    messageId: string,
    text: string,
    channelIdx: number,
    scopeOverride: string | null | undefined,
    senderTimestamp: number,
  ): Promise<void> {
    let enabled: boolean;
    try {
      enabled = await databaseService.settings.getSettingAsBoolean('meshcoreChannelRetryEnabled', false);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] channel-retry setting read failed: ${(err as Error).message}`);
      return;
    }
    if (!enabled) return;
    // Auto Resend (#6240) covers this message instead; arming both would send
    // one more copy than the shared RESEND_MAX allows.
    if (await this.isAutoResendActive()) return;

    const existing = this.pendingChannelRetries.get(messageId);
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      void this.handleChannelRetryTimeout(messageId);
    }, MeshCoreManager.CHANNEL_RETRY_WINDOW_MS);
    this.pendingChannelRetries.set(messageId, {
      text,
      channelIdx,
      scopeOverride,
      retriesLeft: 1,
      timer,
      senderTimestamp,
    });
  }

  /**
   * The channel-send retry window elapsed (#3979 Part 2). If NO repeater was
   * heard re-flooding this message (per the Part 1 echo-attribution, #3987),
   * the send likely reached no one, so resend it exactly ONCE. The resend goes
   * through `performScopedSend` with `isAutoRetry=true` (no new message row / no
   * `message` event / no re-entry onto the data bus, so it can't spawn a fresh
   * automation trigger) and `autoRetryOnMiss=false` (so it re-registers for echo
   * correlation but never arms a second retry — one-shot). Runs inside
   * `runSerialized` so the scope-assert→send pair can't interleave with a
   * concurrent send (#3667).
   */
  private async handleChannelRetryTimeout(messageId: string): Promise<void> {
    // Receive-only (#4547): first statement, before any pending-map bookkeeping
    // or the guarded performScopedSend() primitive below.
    if (!this.canTransmit()) {
      logger.debug(`⏭️ [MeshCore:${this.sourceId}] Channel retry: Skipping - receive-only mode`);
      return;
    }
    const pending = this.pendingChannelRetries.get(messageId);
    if (!pending) return; // already cleared (disconnect) — nothing to do
    this.pendingChannelRetries.delete(messageId);

    // Whatever happens below, the auto-retry is no longer pending: tell open
    // views so they can offer the manual resend (#5512).
    let resentAt: number | undefined;
    try {
      await this.runChannelRetry(messageId, pending, (at) => { resentAt = at; });
    } finally {
      if (resentAt !== undefined) {
        const msg = this.messages.find((m) => m.id === messageId);
        if (msg) msg.lastResendAt = resentAt;
      }
      dataEventEmitter.emitMeshCoreMessageUpdated(
        { id: messageId, autoRetryPending: false, ...(resentAt !== undefined ? { lastResendAt: resentAt } : {}) },
        this.sourceId,
      );
    }
  }

  /**
   * Resolve this source's Required Repeaters gate config (#6193). Reads the
   * new list + mode keys and the legacy single key, then folds them through the
   * shared `readRequiredRepeaters` reader so the server and the UI can never
   * drift. No migration — these are KV settings.
   */
  private async resolveRequiredRepeaters(): Promise<{ keys: string[]; mode: 'any' | 'all' }> {
    const [list, legacy, mode] = await Promise.all([
      databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreRequiredRepeaters'),
      databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreRequiredRepeater'),
      databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreRequiredRepeaterMode'),
    ]);
    return readRequiredRepeaters({
      meshcoreRequiredRepeaters: list,
      meshcoreRequiredRepeater: legacy,
      meshcoreRequiredRepeaterMode: mode,
    });
  }

  /** Body of {@link handleChannelRetryTimeout}; `onResent` fires with the
   *  resend time when the one-shot resend actually went out. */
  private async runChannelRetry(
    messageId: string,
    pending: { text: string; channelIdx: number; scopeOverride: string | null | undefined; retriesLeft: number; senderTimestamp: number },
    onResent: (at: number) => void,
  ): Promise<void> {
    if (!this.connected) return; // torn-down connection can't resend

    // Point-in-time read of the heard-repeater set for this message. The echo
    // handler (`correlateChannelEcho`) awaits its DB write before returning, and
    // the retry window equals the echo-attribution window, so any repeater heard
    // for a genuine echo is already persisted by now. A repeater heard AFTER
    // this read (extremely-late echo) at worst yields one accepted duplicate,
    // which the opt-in explicitly tolerates.
    let heard: Array<{ repeaterHash: string }>;
    try {
      heard = await databaseService.meshcore.getHeardRepeatersForMessage(messageId, this.sourceId);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] channel-retry heard-count read failed: ${(err as Error).message}`);
      return; // can't confirm a miss → don't risk a needless duplicate
    }

    // #6178 → #6193: honour the per-source Required Repeaters gate here too,
    // with the same shared matcher as the user resend. Empty list = default
    // "heard by any". The reader prefers the #6193 list but falls back to the
    // legacy single key, so existing setups keep working with no migration.
    const required = await this.resolveRequiredRepeaters();
    const heardForRetry = requiredRepeatersHeard(
      heard.map((h) => ({ hash: h.repeaterHash })),
      required.keys,
      required.mode,
      [...this.contacts.values()].map((c) => ({ publicKey: c.publicKey, advType: c.advType ?? null })),
    );
    if (heardForRetry) {
      logger.debug(
        `[MeshCore:${this.sourceId}] Channel send ${messageId} heard by ${heard.length} repeater(s) within window` +
        `${required.keys.length > 0 ? ` (required repeater gate '${required.mode}' satisfied)` : ''}; no retry`,
      );
      return;
    }
    if (pending.retriesLeft <= 0) return; // defensive: one-shot already spent

    // L3 (4.17.3 review): a retry the gate alone asked for (some repeater WAS
    // heard) is skipped while this channel is suppressed: an earlier gate retry
    // on it left the gate unmet. A zero-heard miss (#3979) always retries.
    const gateDriven = required.keys.length > 0 && heard.length > 0;
    if (gateDriven) {
      const until = this.gateRetrySuppressedUntil.get(pending.channelIdx) ?? 0;
      if (Date.now() < until) {
        logger.debug(
          `[MeshCore:${this.sourceId}] Channel send ${messageId}: required repeater gate unmet on channel ${pending.channelIdx}, ` +
          `but gate retries there are paused until ${new Date(until).toISOString()}; no retry`,
        );
        return;
      }
    }

    logger.debug(
      gateDriven
        ? `[MeshCore:${this.sourceId}] Channel send ${messageId} heard ${heard.length} repeater(s) but the required ` +
          `repeater gate ('${required.mode}') is unmet; resending once (auto-retry #3979)`
        : `[MeshCore:${this.sourceId}] Channel send ${messageId} heard ZERO repeaters within ` +
          `${MeshCoreManager.CHANNEL_RETRY_WINDOW_MS / 1000}s; resending once (auto-retry #3979)`,
    );

    // Delivery-diagnostics timeline (#4816 Phase 3): the one-shot #3979 channel
    // resend is about to fire. `retry` is non-terminal; attempt is always 1
    // (one-shot). provenance 'observed'.
    this.recordMessageEvent(messageId, 'retry', 'observed', JSON.stringify({ attempt: 1 }));
    onResent(Date.now());

    await this.runSerialized(async () => {
      if (!this.connected) return;
      // isAutoRetry=true: no new bubble / no bus re-entry / no automation re-trigger.
      // autoRetryOnMiss=false: re-register for echo correlation but never re-arm.
      await this.performScopedSend(
        pending.text,
        undefined,
        pending.channelIdx,
        pending.scopeOverride,
        true,
        false,
        // Reuse the ORIGINAL senderTimestamp (#5202): the channel frame has no
        // `attempt` field, so an identical (sender, timestamp, text) payload is
        // what lets normal mesh dedup treat this as the same message rather
        // than a new one. `attempt` is inert for channel sends.
        { attempt: 0, senderTimestamp: pending.senderTimestamp },
        // Credit echoes of the resend to the original bubble (#5512).
        messageId,
      );
    });
    if (gateDriven) this.scheduleGateRetryCheck(messageId, pending.channelIdx);
  }

  /**
   * Channels whose Required Repeaters gate stayed unmet after a gate-driven
   * retry, mapped to when gate retries may resume (L3, 4.17.3 review). One
   * manager is one source, so the key is the channel. In memory on purpose: a
   * restart forgets it, which costs at most one more gate retry per channel
   * before the pause is set again.
   */
  private gateRetrySuppressedUntil = new Map<number, number>();
  static readonly GATE_RETRY_SUPPRESS_MS = 60 * 60 * 1000;

  /**
   * One echo window after a gate-driven resend, re-check the gate for the
   * message (the resend's echoes are credited to it, #5512). Still unmet:
   * pause gate retries on the channel for an hour and warn once.
   */
  private scheduleGateRetryCheck(messageId: string, channelIdx: number): void {
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const heard = await databaseService.meshcore.getHeardRepeatersForMessage(messageId, this.sourceId);
          const required = await this.resolveRequiredRepeaters();
          if (required.keys.length === 0) return;
          const met = requiredRepeatersHeard(
            heard.map((h) => ({ hash: h.repeaterHash })),
            required.keys,
            required.mode,
            [...this.contacts.values()].map((c) => ({ publicKey: c.publicKey, advType: c.advType ?? null })),
          );
          if (met) return;
          const now = Date.now();
          if ((this.gateRetrySuppressedUntil.get(channelIdx) ?? 0) > now) return; // already paused and warned
          this.gateRetrySuppressedUntil.set(channelIdx, now + MeshCoreManager.GATE_RETRY_SUPPRESS_MS);
          logger.warn(
            `[MeshCore:${this.sourceId}] Required repeater gate ('${required.mode}') still unmet on channel ${channelIdx} ` +
            `after an auto-retry; pausing gate-driven retries on this channel for 1 hour. ` +
            `Check the Required Repeaters list: a repeater that is out of range, removed from contacts, or shares a hash prefix keeps the gate unmet.`,
          );
        } catch (err) {
          logger.debug(`[MeshCore:${this.sourceId}] gate re-check after retry failed: ${(err as Error).message}`);
        }
      })();
    }, MeshCoreManager.CHANNEL_RETRY_WINDOW_MS);
    (timer as { unref?: () => void }).unref?.();
  }

  /** Max user-initiated resends per message (#5512). */
  static readonly RESEND_MAX = 3;
  /** Wait after the send, and after each resend, before another (#5512). */
  static readonly RESEND_COOLDOWN_MS = 30_000;
  /** Messages older than this can't be resent (#5512). */
  static readonly RESEND_MAX_AGE_MS = 60 * 60 * 1000;

  /**
   * In-process floor under the persisted resend count (#5512). The persisted
   * `retry` events are the cap across restarts, but if writing one fails the
   * cap must still hold, so the larger of the two counts wins. Entries are
   * dropped once their message is past the resend age limit.
   */
  private readonly resendLedger = new Map<string, { count: number; last: number }>();

  /**
   * Send an emoji reaction to a stored message in MeshCore One format (#5762).
   * One packet, never retried (no echo-miss resend, no DM ack-timeout retry).
   * The row is stored when the radio accepts the packet; a refusal is a typed
   * {@link MeshCoreReactionError}. Dedupes per (target, folded emoji) from us.
   */
  async sendReaction(messageId: string, emoji: string): Promise<MeshCoreMessage> {
    this.requireTransmit();
    const self = this.localNode;
    if (!this.connected || this.deviceType === MeshCoreDeviceType.REPEATER || !self?.publicKey) {
      throw new MeshCoreReactionError('SOURCE_NOT_CONNECTED', 'Source is not connected to a companion radio');
    }
    if (!isReactionEmoji(emoji)) {
      throw new MeshCoreReactionError('INVALID_EMOJI', 'Not a reaction emoji');
    }
    if (!(await isReactionsOutboundEnabled(this.sourceId))) {
      throw new MeshCoreReactionError('REACTIONS_OUTBOUND_DISABLED', 'Sending reactions is turned off for this source');
    }
    // A reorder moves channel slots; let it finish so the row names the right one.
    if (this.channelReorder) {
      await this.channelReorder.done.catch(() => undefined);
    }

    return this.runSerialized(async () => {
      this.requireTransmit();
      const row = await databaseService.meshcore.getMessageForSource(messageId, this.sourceId);
      if (!row) throw new MeshCoreReactionError('MESSAGE_NOT_FOUND', 'Message not found');
      const selfKey = this.localNode?.publicKey ?? self.publicKey;
      const selfName = this.localNode?.name ?? null;
      const plan = planOutboundReaction(row, emoji, {
        selfKey,
        selfName,
        resolvePeerKey: p => this.resolveContactByPrefix(p)?.publicKey ?? null,
        isRoomPeer: k => this.contacts.get(k)?.advType === MeshCoreDeviceType.ROOM_SERVER,
      });

      const folded = foldReactionEmoji(emoji);
      const isOurs = (m: { fromPublicKey: string; fromName?: string | null }): boolean =>
        m.fromPublicKey === 'local'
        || m.fromPublicKey === selfKey
        || (plan.scope === 'channel' && !!selfName && m.fromName === selfName);
      const existing = [
        ...(await databaseService.meshcore.findReactionRows(this.sourceId, { targetId: row.id })),
        ...this.messages.filter(m => m.reactionTargetId === row.id),
      ].find(m => !!m.reactionEmoji && isOurs(m) && foldReactionEmoji(m.reactionEmoji) === folded);
      if (existing) {
        throw new MeshCoreReactionError('DUPLICATE_REACTION', 'You already sent that reaction', existing.id);
      }

      const res = await this.performScopedSend(
        plan.wireText, plan.toPublicKey, plan.channelIdx, undefined, false, false, undefined, undefined, plan.meta,
      );
      if (!res.ok || !res.message) {
        throw new MeshCoreReactionError('SEND_FAILED', 'The radio did not accept the reaction');
      }
      return res.message;
    });
  }

  /**
   * User-initiated resend of one of our channel messages that no repeater was
   * heard relaying (#5512).
   *
   * Sends the SAME bytes again: same text, same wire `sender_timestamp`.
   * MeshCore repeaters dedupe a flood by payload hash (timestamp + "name:
   * text"), so a repeater that already relayed the first copy drops this one
   * and a repeater that missed it carries it. Recipients never see a duplicate.
   *
   * Like the #3979 auto-retry it creates no new row, emits no `message`
   * event and never reaches the data bus, so no automation, notification or
   * Virtual Node relay fires. It never arms the auto-retry. Echoes of it are
   * credited to the original message id.
   *
   * Refusals throw {@link MeshCoreResendError}; receive-only throws
   * TxDisabledError. Limits: {@link RESEND_MAX} user resends per message,
   * {@link RESEND_COOLDOWN_MS} after the send and after each resend, and
   * nothing older than {@link RESEND_MAX_AGE_MS}. The count and cooldown come
   * from persisted `retry` events, so a restart resets neither.
   */
  async resendChannelMessage(
    messageId: string,
    opts: { auto?: boolean } = {},
  ): Promise<{ id: string; resendCount: number; lastResendAt: number }> {
    this.requireTransmit();
    if (!this.connected || this.deviceType === MeshCoreDeviceType.REPEATER) {
      throw new MeshCoreResendError('SOURCE_NOT_CONNECTED', 'Source is not connected to a companion radio');
    }
    // #5379: a reorder moves this message's channel; let it finish so the row
    // names the slot the channel now lives in.
    if (this.channelReorder) {
      await this.channelReorder.done.catch(() => undefined);
    }

    return this.runSerialized(async () => {
      this.requireTransmit();
      const row = await databaseService.meshcore.getMessageForSource(messageId, this.sourceId);
      if (!row) {
        throw new MeshCoreResendError('MESSAGE_NOT_FOUND', 'Message not found');
      }
      if (row.reactionEmoji) {
        throw new MeshCoreResendError('RESEND_UNAVAILABLE', 'A reaction is never resent');
      }
      const selfKey = this.localNode?.publicKey;
      if (row.fromPublicKey !== 'local' && row.fromPublicKey !== selfKey) {
        throw new MeshCoreResendError('NOT_OWN_MESSAGE', 'Only messages this source sent can be resent');
      }
      // #6194: resend now covers DMs too, at parity with channel sends. A DM is
      // any non-channel send to a real recipient that is not a room post.
      const channelMatch = /^channel-(\d+)$/.exec(row.toPublicKey ?? '');
      const isDm = !channelMatch && !!row.toPublicKey && row.messageType !== 'room_post';
      if (!channelMatch && !isDm) {
        throw new MeshCoreResendError('NOT_RESENDABLE', 'Only channel or direct messages can be resent');
      }
      // A DM the recipient's radio acknowledged (ACK / SendConfirmed) is
      // delivered — never offer to resend it (#6194). Channel sends have no ack,
      // so this only applies to DMs. Delivery is persisted as a `delivered`
      // message-event (not a row column), the same source the backlog reads, so
      // it survives a restart. The heard-by gate below still applies.
      if (isDm) {
        const delivered = await databaseService.messageEvents.getEventsForMessages(
          this.sourceId, [messageId], 'delivered',
        );
        if (delivered.length > 0) {
          throw new MeshCoreResendError('ALREADY_DELIVERED', 'This message was already delivered');
        }
      }
      // A picture sent as group data (#6698) has no wire timestamp; it is
      // resent as the same datagram, rebuilt from its text.
      const isDatagram = !!channelMatch && isChannelDatagramSend(row);
      if (row.senderTimestamp == null && !isDatagram) {
        throw new MeshCoreResendError(
          'RESEND_UNAVAILABLE',
          'This message was sent before resend support and has no stored timestamp',
        );
      }
      const now = Date.now();
      if (now - Number(row.timestamp) > MeshCoreManager.RESEND_MAX_AGE_MS) {
        throw new MeshCoreResendError('RESEND_TOO_OLD', 'This message is too old to resend');
      }
      if (this.pendingChannelRetries.has(messageId)) {
        throw new MeshCoreResendError(
          'AUTO_RETRY_PENDING',
          'An automatic retry is already scheduled for this message',
          Math.ceil(MeshCoreManager.CHANNEL_RETRY_WINDOW_MS / 1000),
        );
      }
      // An echo that lands after this read and before the RF send costs at most
      // one copy that repeaters which heard the original drop by hash.
      const heard = await databaseService.meshcore.getHeardRepeatersForMessage(messageId, this.sourceId);
      // #6178 → #6193: with a per-source Required Repeaters list set, the send
      // counts as heard only once the ANY/ALL gate is satisfied (conservative
      // unique-prefix match per key, shared with the UI via
      // `requiredRepeatersHeard`). Empty list = today's "heard by any repeater"
      // rule, byte-for-byte. The reader folds the legacy single key in too.
      const required = await this.resolveRequiredRepeaters();
      const alreadyHeard = requiredRepeatersHeard(
        heard.map((h) => ({ hash: h.repeaterHash })),
        required.keys,
        required.mode,
        [...this.contacts.values()].map((c) => ({ publicKey: c.publicKey, advType: c.advType ?? null })),
      );
      if (alreadyHeard) {
        throw new MeshCoreResendError('ALREADY_HEARD', 'A repeater already relayed this message');
      }
      const events = await databaseService.messageEvents.getEventsForMessages(this.sourceId, [messageId], 'retry');
      const persisted = MeshCoreManager.summarizeResends(events);
      for (const [id, entry] of this.resendLedger) {
        if (now - entry.last > MeshCoreManager.RESEND_MAX_AGE_MS) this.resendLedger.delete(id);
      }
      const ledger = this.resendLedger.get(messageId);
      const summary = {
        resendCount: Math.max(persisted.resendCount, ledger?.count ?? 0),
        lastResendAt: Math.max(persisted.lastResendAt ?? 0, ledger?.last ?? 0) || null,
      };
      if (summary.resendCount >= MeshCoreManager.RESEND_MAX) {
        throw new MeshCoreResendError(
          'RESEND_LIMIT',
          `This message has already been resent ${MeshCoreManager.RESEND_MAX} times`,
        );
      }
      const lastActivity = Math.max(Number(row.timestamp), summary.lastResendAt ?? 0);
      const waitMs = lastActivity + MeshCoreManager.RESEND_COOLDOWN_MS - now;
      if (waitMs > 0) {
        throw new MeshCoreResendError(
          'RESEND_COOLDOWN',
          'Wait before resending this message',
          Math.ceil(waitMs / 1000),
        );
      }

      // A message sent under an override name (#6282) is re-sent raw with the
      // same name, timestamp and text, never through the normal path (which
      // would put the real node name on it). It needs the override to still be
      // allowed: a name removed from the list must not keep resending.
      if (row.senderNameOverride) {
        if (!channelMatch) {
          throw new MeshCoreResendError('RESEND_UNAVAILABLE', 'Only a channel message can carry a sender name');
        }
        const policy = await readSenderNamePolicy(this.sourceId);
        const allowed = checkSenderName(policy, row.senderNameOverride);
        if (!allowed.ok) {
          throw new MeshCoreResendError('RESEND_UNAVAILABLE', 'This sender name is no longer allowed on this source');
        }
        let rawResult: MeshCoreSendResult;
        try {
          rawResult = await this.performRawChannelSend({
            text: row.text,
            channelIdx: Number(channelMatch[1]),
            senderName: allowed.name,
            scopeOverride: row.scopeName ?? undefined,
            resend: { senderTimestamp: Number(row.senderTimestamp), messageId },
          });
        } catch (err) {
          if (isMeshCoreSenderNameError(err)) {
            throw new MeshCoreResendError(
              err.code === 'SEND_FAILED' || err.code === 'TABLE_FULL' || err.code === 'ILLEGAL_ARG' ? 'SEND_FAILED' : 'RESEND_UNAVAILABLE',
              err.message,
            );
          }
          throw err;
        }
        if (!rawResult.ok) throw new MeshCoreResendError('SEND_FAILED', 'The radio did not accept the resend');
        return this.finishUserResend(messageId, summary.resendCount, false, opts.auto === true);
      }

      if (isDatagram) {
        const sent = await this.resendChannelDatagram(
          row.text,
          Number(channelMatch![1]),
          row.scopeName ?? undefined,
          messageId,
          row.fromName ?? null,
        );
        if (!sent) throw new MeshCoreResendError('SEND_FAILED', 'The radio did not accept the resend');
        return this.finishUserResend(messageId, summary.resendCount, false, opts.auto === true);
      }

      // Channel resend goes out on the channel slot; a DM resend (#6194) goes
      // out to the recipient's public key via the same DM send path. Both reuse
      // the original wire timestamp so repeaters that saw the original drop the
      // copy, and both pass isAutoRetry=true (no new row/event/bus re-entry) and
      // `messageId` so the echo credits the original row.
      const result = await this.performScopedSend(
        row.text,
        channelMatch ? undefined : (row.toPublicKey ?? undefined),
        channelMatch ? Number(channelMatch[1]) : undefined,
        // Re-use the region the original went out under; null = resolve the
        // channel/default scope as a normal send would.
        row.scopeName ?? undefined,
        // isAutoRetry=true: no new row, no `message` event, no bus re-entry.
        true,
        // Never arm the #3979 auto-retry on a user resend.
        false,
        // Same wire timestamp ⇒ repeaters that saw the original drop this copy.
        { attempt: 0, senderTimestamp: Number(row.senderTimestamp) },
        messageId,
      );
      if (!result.ok) {
        throw new MeshCoreResendError('SEND_FAILED', 'The radio did not accept the resend');
      }

      return this.finishUserResend(messageId, summary.resendCount, isDm, opts.auto === true);
    });
  }

  /**
   * True when a repeater's echo of this own channel send fits the companion's
   * RX log, so heard-by can see it (#6698). `datagramLength` set = group data,
   * else channel text under `senderName` (default: our node name). `scoped`
   * is true unless the send was explicitly unscoped: a null region falls back
   * to the node's own default, which may add transport codes.
   */
  private isOwnChannelEchoObservable(
    text: string,
    scoped: boolean,
    datagramLength?: number,
    senderName: string = this.localNode?.name ?? '',
  ): boolean {
    const plaintext = datagramLength !== undefined
      ? groupDataPlaintextLength(datagramLength)
      : groupTextPlaintextLength(senderName, text);
    return isChannelEchoObservable(plaintext, { scoped, pathHashWidth: this.sendPathHashSize });
  }

  /**
   * Resend a picture that went out as group data (#6698). Rebuilds the same
   * datagram from the stored text and the name it was sent under, so the
   * packet is byte-identical (group data has no timestamp) and repeaters that
   * relayed the first copy drop this one by hash. Creates no row and emits no
   * event; the echo credits `messageId`. Caller holds the serialized lane and
   * has applied every resend limit.
   */
  private async resendChannelDatagram(
    text: string,
    channelIdx: number,
    scopeOverride: string | undefined,
    messageId: string,
    senderName: string | null,
  ): Promise<boolean> {
    if (!(await this.supportsChannelData())) {
      throw new MeshCoreResendError('RESEND_UNAVAILABLE', 'This radio can no longer send pictures as group data');
    }
    const datagram = encodeMcoChannelDatagram(text, senderName ?? this.localNode?.name ?? '');
    if (!datagram) {
      throw new MeshCoreResendError('RESEND_UNAVAILABLE', 'This picture can not be rebuilt as group data');
    }
    try {
      const normalized = MeshCoreManager.normalizeScopeOverride(scopeOverride);
      const region = normalized !== undefined ? normalized : await this.resolveScopeForSend(channelIdx);
      await this.applyFloodScope(region);
      const datagramHex = Buffer.from(datagram).toString('hex');
      const response = await this.sendBridgeCommand('send_channel_data', {
        channel_idx: channelIdx,
        data_type: MCO_ADVANCED_DATA_TYPE,
        payload_hex: datagramHex,
      });
      if (!response.success) return false;
      this.registerPendingChannelSend(messageId, channelIdx, text, { datagramHex });
      void this.followChannelSendInCoreScope(messageId, channelIdx, { datagramHex }, true);
      return true;
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Picture resend failed: ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * Record a successful resend: ledger, persisted `retry` event, bubble update.
   * `auto` marks an Auto Resend (#6240); it counts toward the same
   * {@link RESEND_MAX} as a user resend (see {@link summarizeResends}).
   */
  private async finishUserResend(
    messageId: string,
    prevCount: number,
    isDm: boolean,
    auto = false,
  ): Promise<{ id: string; resendCount: number; lastResendAt: number }> {
    const resentAt = Date.now();
    const resendCount = prevCount + 1;
    this.resendLedger.set(messageId, { count: resendCount, last: resentAt });
    // Awaited, not fire-and-forget: this row IS the cap, so it must land
    // before the next resend request reads it.
    try {
      await databaseService.messageEvents.recordEvent({
        sourceId: this.sourceId,
        messageId,
        eventType: 'retry',
        provenance: 'observed',
        timestamp: resentAt,
        detail: JSON.stringify(auto ? { attempt: resendCount, auto: true } : { attempt: resendCount, userInitiated: true }),
      });
    } catch (err) {
      logger.warn(
        `[MeshCore:${this.sourceId}] Failed to record resend event for ${messageId}: ${(err as Error).message}`,
      );
    }
    const msg = this.messages.find((m) => m.id === messageId);
    if (msg) {
      msg.resendCount = resendCount;
      msg.lastResendAt = resentAt;
    }
    dataEventEmitter.emitMeshCoreMessageUpdated(
      { id: messageId, resendCount, lastResendAt: resentAt },
      this.sourceId,
    );
    logger.info(
      `[MeshCore:${this.sourceId}] ${auto ? 'Auto' : 'User'} resend ${resendCount}/${MeshCoreManager.RESEND_MAX} of ${isDm ? 'direct' : 'channel'} message ${messageId}`,
    );
    return { id: messageId, resendCount, lastResendAt: resentAt };
  }

  // ---------------------------------------------------------------------------
  // Auto Resend until the Required Repeater(s) hear it (#6240)
  // ---------------------------------------------------------------------------
  //
  // Opt-in per source (`meshcoreAutoResendEnabled`), and only while a Required
  // Repeater(s) list is set. Every own channel or DM send arms a timer; on fire
  // it goes through resendChannelMessage, so it shares every manual-resend
  // limit: RESEND_COOLDOWN_MS between copies, RESEND_MAX copies per message
  // (manual and auto together, persisted, so a restart resets nothing),
  // RESEND_MAX_AGE_MS, and the refusals for a heard or delivered message.

  /** How long Auto Resend pauses for a target whose rule stayed unmet after RESEND_MAX copies. */
  static readonly AUTO_RESEND_PAUSE_MS = 60 * 60 * 1000;
  /** Spacing between messages re-armed by the connect sweep, so a reconnect is not a burst. */
  static readonly AUTO_RESEND_SWEEP_SPACING_MS = 5_000;

  /** Pending Auto Resend timers by message id. */
  private readonly autoResendTimers = new Map<string, NodeJS.Timeout>();
  /**
   * Targets (`channel-N` or a DM contact key) where Auto Resend is paused until
   * the given time. In memory, like {@link gateRetrySuppressedUntil}: a restart
   * forgets it, which costs at most RESEND_MAX more copies before it is set again.
   */
  private readonly autoResendPausedUntil = new Map<string, number>();

  /** Auto Resend is on for this source AND a Required Repeater(s) list is set. Read at use, never cached. */
  private async isAutoResendActive(): Promise<boolean> {
    try {
      const on = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoResendEnabled');
      if (on !== 'true') return false;
      const required = await this.resolveRequiredRepeaters();
      return required.keys.length > 0;
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] Auto Resend setting read failed: ${(err as Error).message}`);
      return false;
    }
  }

  private armAutoResend(messageId: string, target: string, delayMs: number): void {
    const existing = this.autoResendTimers.get(messageId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.autoResendTimers.delete(messageId);
      void this.runAutoResend(messageId, target);
    }, Math.max(0, delayMs));
    (timer as { unref?: () => void }).unref?.();
    this.autoResendTimers.set(messageId, timer);
  }

  private clearAutoResendTimers(): void {
    for (const timer of this.autoResendTimers.values()) clearTimeout(timer);
    this.autoResendTimers.clear();
  }

  /** Arm Auto Resend for a just-sent message when it is on for this source. */
  private async maybeArmAutoResend(messageId: string, target: string): Promise<void> {
    if (!(await this.isAutoResendActive())) return;
    this.armAutoResend(messageId, target, MeshCoreManager.RESEND_COOLDOWN_MS);
  }

  /**
   * One Auto Resend attempt. Re-arms only on a wait (cooldown, a pending #3979
   * retry, a DM still in its ack cascade); any other refusal or error ends
   * Auto Resend for the message, so a failing radio cannot loop.
   */
  private async runAutoResend(messageId: string, target: string): Promise<void> {
    if (!this.connected || !this.canTransmit()) return;
    if (!(await this.isAutoResendActive())) return;
    const pausedUntil = this.autoResendPausedUntil.get(target) ?? 0;
    if (Date.now() < pausedUntil) return;
    // A DM still in its firmware ack-retry cascade (#3977): wait for it.
    if ([...this.pendingDmRetries.values()].some((r) => r.messageId === messageId)) {
      this.armAutoResend(messageId, target, MeshCoreManager.RESEND_COOLDOWN_MS);
      return;
    }
    let result: { resendCount: number };
    try {
      result = await this.resendChannelMessage(messageId, { auto: true });
    } catch (err) {
      if (err instanceof MeshCoreResendError && err.code === 'RESEND_COOLDOWN') {
        this.armAutoResend(messageId, target, (err.retryAfterSeconds ?? 1) * 1000);
      } else if (err instanceof MeshCoreResendError && err.code === 'AUTO_RETRY_PENDING') {
        this.armAutoResend(messageId, target, MeshCoreManager.CHANNEL_RETRY_WINDOW_MS);
      } else {
        logger.debug(`[MeshCore:${this.sourceId}] Auto Resend of ${messageId} stopped: ${(err as Error).message}`);
      }
      return;
    }
    if (result.resendCount < MeshCoreManager.RESEND_MAX) {
      this.armAutoResend(messageId, target, MeshCoreManager.RESEND_COOLDOWN_MS);
      return;
    }
    // That was the last copy. One echo window later, pause the target if the
    // rule is still unmet: a wrong Required Repeater(s) list must not cost
    // RESEND_MAX extra floods on every message.
    const timer = setTimeout(() => {
      this.autoResendTimers.delete(messageId);
      void this.pauseAutoResendIfUnmet(messageId, target);
    }, MeshCoreManager.CHANNEL_RETRY_WINDOW_MS);
    (timer as { unref?: () => void }).unref?.();
    this.autoResendTimers.set(messageId, timer);
  }

  private async pauseAutoResendIfUnmet(messageId: string, target: string): Promise<void> {
    try {
      const required = await this.resolveRequiredRepeaters();
      if (required.keys.length === 0) return;
      const heard = await databaseService.meshcore.getHeardRepeatersForMessage(messageId, this.sourceId);
      const met = requiredRepeatersHeard(
        heard.map((h) => ({ hash: h.repeaterHash })),
        required.keys,
        required.mode,
        [...this.contacts.values()].map((c) => ({ publicKey: c.publicKey, advType: c.advType ?? null })),
      );
      if (met) return;
      if (!target.startsWith('channel-')) {
        const delivered = await databaseService.messageEvents.getEventsForMessages(this.sourceId, [messageId], 'delivered');
        if (delivered.length > 0) return;
      }
      const now = Date.now();
      if ((this.autoResendPausedUntil.get(target) ?? 0) > now) return;
      this.autoResendPausedUntil.set(target, now + MeshCoreManager.AUTO_RESEND_PAUSE_MS);
      logger.warn(
        `[MeshCore:${this.sourceId}] Auto Resend: required repeater rule ('${required.mode}') still unmet after ` +
        `${MeshCoreManager.RESEND_MAX} resends to ${target.startsWith('channel-') ? target : `contact ${target.slice(0, 12)}`}; ` +
        `pausing Auto Resend there for 1 hour. Check the Required Repeaters list: a repeater that is out of range, ` +
        `removed from contacts, or shares a hash prefix keeps the rule unmet. Manual Resend still works.`,
      );
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] Auto Resend re-check failed: ${(err as Error).message}`);
    }
  }

  /**
   * On connect, arm Auto Resend for this source's own sends from the last
   * RESEND_MAX_AGE_MS. Only arms timers, spaced out; resendChannelMessage
   * still applies the persisted count and cooldown, so a restart never sends
   * more than RESEND_MAX copies of a message or sends one early.
   */
  private async armAutoResendForRecentSends(): Promise<void> {
    if (!(await this.isAutoResendActive())) return;
    const selfKey = this.localNode?.publicKey;
    const now = Date.now();
    const rows = await databaseService.meshcore.getRecentMessages(500, this.sourceId);
    let armed = 0;
    for (const row of rows) {
      if (now - Number(row.timestamp) > MeshCoreManager.RESEND_MAX_AGE_MS) continue;
      if (row.fromPublicKey !== 'local' && row.fromPublicKey !== selfKey) continue;
      if (row.reactionEmoji || !row.toPublicKey) continue;
      const isDatagram = isChannelDatagramSend(row);
      if (row.senderTimestamp == null && !isDatagram) continue;
      if (row.toPublicKey.startsWith('channel-') && !row.senderNameOverride) {
        // Skip a send whose echo is too big to ever be heard (#6698). The row
        // can't tell explicit-unscoped from the node's own default region, so
        // count the transport bytes (the conservative side).
        const name = row.fromName ?? this.localNode?.name ?? '';
        const datagramLength = isDatagram ? encodeMcoChannelDatagram(row.text, name)?.length : undefined;
        if (isDatagram && datagramLength === undefined) continue;
        if (!this.isOwnChannelEchoObservable(row.text, true, datagramLength, name)) continue;
      }
      if (this.autoResendTimers.has(row.id)) continue;
      this.armAutoResend(
        row.id,
        row.toPublicKey,
        MeshCoreManager.RESEND_COOLDOWN_MS + armed * MeshCoreManager.AUTO_RESEND_SWEEP_SPACING_MS,
      );
      armed++;
    }
    if (armed > 0) logger.debug(`[MeshCore:${this.sourceId}] Auto Resend: re-armed ${armed} recent send(s) after connect`);
  }

  /**
   * Send a self-advert with an explicit reach (see src/types/meshcoreAdvert.ts).
   *
   * - Companion: CMD_SEND_SELF_ADVERT with type byte 0 (zero-hop) or 1 (flood).
   *   Only floods carry the default scope (#3667); zero-hop is never forwarded,
   *   so scope does not apply to it.
   * - Repeater: CLI `advert.zerohop` or `advert`. Firmware that predates
   *   `advert.zerohop` prefix-matches it as `advert` and FLOODS — detected from
   *   the reply and thrown as MeshCoreZeroHopAdvertUnsupportedError rather than
   *   reported as a zero-hop success.
   *
   * Every successful flood (manual or automated) stamps
   * `meshcoreLastFloodAdvertAt`, the per-source floor that
   * {@link sendAutomatedAdvert} checks. Manual callers use this method directly
   * and are not blocked by that floor.
   */
  async sendAdvert(mode: MeshCoreAdvertMode): Promise<boolean> {
    if (!isMeshCoreAdvertMode(mode)) {
      throw new Error(`Invalid advert mode: ${String(mode)}`);
    }
    if (!this.connected) {
      return false;
    }

    this.requireTransmit();

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      if (mode === 'zero_hop' && this.repeaterZeroHopAdvertUnsupported) {
        throw new MeshCoreZeroHopAdvertUnsupportedError(false);
      }
      let reply: string;
      try {
        reply = await this.sendRepeaterCommand(mode === 'flood' ? 'advert' : 'advert.zerohop');
      } catch (error) {
        logger.error('[MeshCore] Failed to send advert:', error);
        return false;
      }
      const outcome = classifyRepeaterAdvertReply(reply);
      if (mode === 'zero_hop' && outcome === 'flood') {
        // Old firmware: the request went out as a FLOOD. Count it against the
        // floor and refuse further zero-hop requests on this connection.
        this.repeaterZeroHopAdvertUnsupported = true;
        await this.recordFloodAdvert();
        logger.error(`[MeshCore:${this.sourceId}] Repeater firmware does not support advert.zerohop — it sent a FLOOD advert instead. Update the repeater firmware.`);
        throw new MeshCoreZeroHopAdvertUnsupportedError(true);
      }
      if (outcome === 'error') {
        logger.error(`[MeshCore:${this.sourceId}] Repeater rejected ${mode} advert: ${reply}`);
        return false;
      }
      if (mode === 'flood') await this.recordFloodAdvert();
      logger.debug(`[MeshCore] ${mode} advert sent (Repeater)`);
      return true;
    }

    try {
      const send = () => this.sendBridgeCommand('send_advert', { mode });
      // Floods carry the default scope (#3667). Zero-hop is never forwarded,
      // so it only needs ordering with other sends, not a scope assertion.
      const response = mode === 'flood'
        ? await this.sendWithDefaultScope(send)
        : await this.runSerialized(send);
      if (response.success) {
        if (mode === 'flood') await this.recordFloodAdvert();
        logger.debug(`[MeshCore] ${mode} advert sent (Companion)`);
        return true;
      }
      return false;
    } catch (error) {
      logger.error('[MeshCore] Failed to send advert:', error);
      return false;
    }
  }

  /**
   * Advert entry point for AUTOMATED senders (auto-announce burst, timer
   * triggers, automation actions). Zero-hop passes straight through. A flood
   * is allowed at most once per MESHCORE_AUTOMATED_FLOOD_ADVERT_MIN_INTERVAL_MS
   * per source, measured from the last flood of ANY origin as persisted in the
   * DB — so restarts and settings saves cannot reset it. A flood inside the
   * window is skipped (not downgraded) and reported as not sent.
   *
   * Errors from sendAdvert (receive-only, unsupported zero-hop) propagate so
   * each caller's existing error handling applies.
   */
  async sendAutomatedAdvert(mode: MeshCoreAdvertMode, origin: string): Promise<{ sent: boolean; reason?: string }> {
    if (mode !== 'flood') {
      const ok = await this.sendAdvert(mode);
      return ok ? { sent: true } : { sent: false, reason: 'advert failed' };
    }
    const task = this.floodAdvertGate.then(async () => {
      const last = await this.getLastFloodAdvertAt();
      const elapsed = last === null ? null : Date.now() - last;
      // |elapsed| so a clock that stepped backwards cannot block floods for
      // longer than one window.
      if (elapsed !== null && Math.abs(elapsed) < MESHCORE_AUTOMATED_FLOOD_ADVERT_MIN_INTERVAL_MS) {
        const minutes = Math.max(0, Math.round(elapsed / 60000));
        const reason = `flood advert skipped: last flood was ${minutes} min ago (automated flood adverts are limited to one per ${MESHCORE_AUTOMATED_FLOOD_ADVERT_MIN_INTERVAL_MS / 60000} min)`;
        logger.info(`[MeshCore:${this.sourceId}] ${origin}: ${reason}`);
        return { sent: false, reason };
      }
      const ok = await this.sendAdvert('flood');
      return ok ? { sent: true } : { sent: false, reason: 'advert failed' };
    });
    this.floodAdvertGate = task.then(() => undefined, () => undefined);
    return task;
  }

  /** Last flood advert time (ms) for this source, or null if none/unparseable. */
  async getLastFloodAdvertAt(): Promise<number | null> {
    const raw = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreLastFloodAdvertAt');
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  private async recordFloodAdvert(): Promise<void> {
    try {
      await databaseService.settings.setSourceSetting(this.sourceId, 'meshcoreLastFloodAdvertAt', String(Date.now()));
    } catch (err) {
      logger.error(`[MeshCore:${this.sourceId}] Failed to record flood advert time: ${(err as Error).message}`);
    }
  }

  /**
   * Reset the cached forwarding route ("out_path") for a contact so the
   * next send re-discovers the route via flooding. Wraps the firmware's
   * CMD_RESET_PATH; on success the in-memory contact + meshcore_nodes row
   * are cleared so the UI reflects the new state without waiting for a
   * PathUpdated push.
   *
   * Returns `true` on success, `false` if the device rejected the request
   * (unknown contact, transient backend error) or this isn't a Companion.
   */
  async resetContactPath(publicKey: string): Promise<boolean> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Reset-path requires Companion firmware');
      return false;
    }
    if (!this.connected) {
      return false;
    }
    this.requireTransmit();
    try {
      const response = await this.sendBridgeCommand('reset_path', { public_key: publicKey });
      if (!response.success) {
        logger.warn(`[MeshCore] reset_path failed for ${publicKey}: ${response.error}`);
        return false;
      }
      const existing = this.contacts.get(publicKey);
      if (existing) {
        // Leave lastSeen alone (#5341): a path reset is a local write to the
        // companion, not evidence the node was heard. The DM-ack-timeout retry
        // calls this precisely BECAUSE the node went silent, so stamping "now"
        // here bumped an offline node's Last Heard on every failed DM.
        const updated: MeshCoreContact = {
          ...existing,
          outPath: null,
          pathLen: null,
        };
        this.contacts.set(publicKey, updated);
        void this.persistContact(updated);
        this.emit('contacts_updated', { sourceId: this.sourceId, contact: updated });
        dataEventEmitter.emitMeshCoreContactUpdated(updated, this.sourceId);
      }
      logger.debug(`[MeshCore] Reset path for ${publicKey.substring(0, 16)}…`);
      return true;
    } catch (error) {
      logger.error('[MeshCore] resetContactPath threw:', error);
      return false;
    }
  }

  /**
   * Send a path-discovery request (firmware CMD 52) for a contact. This
   * floods a lightweight telemetry request to the contact; when the
   * response arrives, the firmware learns the forwarding route via its
   * normal PATH return mechanism and fires a PathUpdated push. The path
   * update is handled asynchronously by the existing push listener —
   * this method only confirms the flood was accepted by the device.
   */
  /**
   * Who asked for each in-flight path discovery (4.17.3 review M3), keyed by
   * contact public key. The reply arrives as a push with no request id, so
   * this is the only link back. In-memory: a lost entry makes the reply read
   * as automatic, the quiet direction.
   */
  private pendingDiscoveryOrigins = new Map<string, { automatic: boolean; expiresAt: number }>();
  private static readonly DISCOVERY_ORIGIN_MIN_TTL_MS = 60_000;

  /** True when a path-discovery reply for `publicKey` was not user-started. Consumes the entry. */
  private takeDiscoveryWasAutomatic(publicKey: string): boolean {
    const entry = this.pendingDiscoveryOrigins.get(publicKey);
    this.pendingDiscoveryOrigins.delete(publicKey);
    const now = Date.now();
    for (const [k, v] of this.pendingDiscoveryOrigins) {
      if (v.expiresAt < now) this.pendingDiscoveryOrigins.delete(k);
    }
    if (!entry || entry.expiresAt < now) return true;
    return entry.automatic;
  }

  // ============ Automatic-flood budget (#6748) ============

  /** True when a request to this contact goes direct (known out path), so it floods nothing. */
  hasKnownOutPath(publicKey: string): boolean {
    return hasKnownOutPath(this.contacts.get(publicKey) ?? this.contacts.get(publicKey.toLowerCase()));
  }

  /** Floods still allowed today. A read only: use it to skip early, never to authorise a send. */
  async getAutoFloodBudgetRemaining(now: number = Date.now()): Promise<number> {
    try {
      return await autoFloodBudgetRemaining(this.sourceId, now);
    } catch {
      return 0;
    }
  }

  /** Log a skipped automatic flood for the last-24 h counters. */
  noteAutoFloodSkip(reason: AutoFloodSkipReason, now: number = Date.now()): void {
    this.autoFloodSkips.push({ t: now, reason });
    if (this.autoFloodSkips.length > AUTO_FLOOD_SKIP_LOG_CAP) {
      this.autoFloodSkips.splice(0, this.autoFloodSkips.length - AUTO_FLOOD_SKIP_LOG_CAP);
    }
  }

  /**
   * Gate for an AUTOMATIC request to `publicKey`. A neighbour / telemetry
   * request on a known path goes direct: allowed, nothing counted. Otherwise
   * (and always for path discovery) it floods, so claim `count` slots of
   * the daily budget under its lock. Manual actions must not call this.
   */
  async claimAutomaticFloodSlot(
    publicKey: string,
    kind: AutoFloodKind,
    count: number = 1,
    now: number = Date.now(),
  ): Promise<{ allowed: boolean; flood: boolean }> {
    // Path discovery (CMD 52) floods even when a path is known.
    if (kind !== 'path_discovery' && this.hasKnownOutPath(publicKey)) return { allowed: true, flood: false };
    const claim = await claimAutoFloodSlot(this.sourceId, kind, now, count);
    if (!claim.claimed) {
      this.noteAutoFloodSkip('budget', now);
      logger.debug(`[MeshCore:${this.sourceId}] Automatic ${kind} to ${publicKey.substring(0, 16)}… skipped: daily flood budget spent (${claim.used}/${claim.budget})`);
    }
    return { allowed: claim.claimed, flood: true };
  }

  /**
   * #6748: the fewest flood packets a saved-login request to `publicKey`
   * sends: 0 on a known path (direct), else the request plus one login when
   * no remembered session is open.
   */
  async minAutoFloodCost(publicKey: string): Promise<number> {
    if (this.hasKnownOutPath(publicKey)) return 0;
    const sessionOpen = await this.getAdminSession(publicKey).then((r) => r.active, () => false);
    return sessionOpen ? 1 : 2;
  }

  /**
   * #6748: true when today's remaining budget covers the minimum flood cost of
   * a saved-login request (login if needed + the request), so a job never
   * sends a login flood and then runs out before its request. Read-only:
   * the per-packet gate still authorises each send.
   */
  async autoFloodMinCostCovered(publicKey: string, now: number = Date.now()): Promise<boolean> {
    const cost = await this.minAutoFloodCost(publicKey);
    if (cost === 0) return true;
    return (await this.getAutoFloodBudgetRemaining(now)) >= cost;
  }

  /**
   * #6748: a gate an automatic job hands to every send of one operation, so
   * each flooded packet (login attempt, request, page, retry) takes its own
   * slot. A packet on a known path passes free; the path is re-read per packet.
   */
  automaticFloodGate(publicKey: string, kind: Exclude<AutoFloodKind, 'path_discovery'>): AutoFloodGate {
    return async () => (await this.claimAutomaticFloodSlot(publicKey, kind, 1)).allowed;
  }

  /** Last-24 h counters for the flood-budget settings panel. */
  async getAutoFloodStats(now: number = Date.now()): Promise<AutoFloodStats> {
    const dayAgo = now - 24 * 60 * 60 * 1000;
    const [budget, sends] = await Promise.all([
      readAutoFloodBudget(this.sourceId),
      recentAutoFloods(this.sourceId, now),
    ]);
    this.autoFloodSkips = this.autoFloodSkips.filter(e => e.t > dayAgo);
    return {
      budget,
      sent: {
        total: sends.length,
        neighbours: sends.filter(x => x.k === 'neighbours').length,
        telemetry: sends.filter(x => x.k === 'telemetry').length,
      },
      skipped: { budget: this.autoFloodSkips.filter(e => e.reason === 'budget').length },
    };
  }

  /** Scheduled and Automation Engine traces are automatic; manual / API ones are user-started (M3). */
  static isAutomaticTraceOrigin(origin: MeshCoreTraceRunOrigin | undefined): boolean {
    return origin === 'schedule' || origin === 'automation';
  }

  async discoverContactPath(publicKey: string, opts: { automatic?: boolean } = {}): Promise<false | MeshCoreDiscoverPathResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Discover-path requires Companion firmware');
      return false;
    }
    if (!this.connected) {
      return false;
    }
    this.requireTransmit();
    try {
      const response = await this.sendBridgeCommand('discover_path', { public_key: publicKey }, 15000);
      if (!response.success) {
        logger.warn(`[MeshCore] discover_path failed for ${publicKey}: ${response.error}`);
        return false;
      }
      const raw = (response.data as { suggested_timeout_ms?: unknown } | undefined)?.suggested_timeout_ms;
      const suggestedTimeoutMs = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
      logger.debug(`[MeshCore] Path discovery sent for ${publicKey.substring(0, 16)}… (suggested timeout ${suggestedTimeoutMs}ms)`);
      const discoveryTimeoutMs = meshcorePathDiscoveryTimeoutMs(suggestedTimeoutMs);
      // M3: remember who asked, so the reply's alert goes to the right preference.
      this.pendingDiscoveryOrigins.set(publicKey, {
        automatic: opts.automatic === true,
        expiresAt: Date.now() + Math.max(discoveryTimeoutMs, MeshCoreManager.DISCOVERY_ORIGIN_MIN_TTL_MS),
      });
      // #5508: the UI counts down this budget. UI-only — nothing is resent.
      return { suggestedTimeoutMs, discoveryTimeoutMs };
    } catch (error) {
      logger.error('[MeshCore] discoverContactPath threw:', error);
      return false;
    }
  }

  /**
   * Active node discovery ("Discover Nearby Nodes" / "Discover Repeaters").
   * Broadcasts a zero-hop NODE_DISCOVER_REQ (CMD 55) with a node-type filter;
   * nodes in DIRECT radio range whose type matches reply (also zero-hop,
   * rate-limited and jittered by firmware) over the next few seconds. Each
   * responder is auto-added as a contact by the native backend and mirrored
   * here via the `node_discovered` bridge event. Resolves after the collection
   * window with the count of unique responders and how many were new.
   *
   * Companion-only — repeaters/room servers cannot initiate discovery.
   *
   * @param filter  bitmask of (1 << ADV_TYPE); see `MeshCoreDiscoverFilter`.
   * @param windowMs how long to collect responses before resolving (default 8s).
   */
  async discoverNodes(
    filter: number,
    windowMs: number = 8000,
    fetchNames: boolean = false,
  ): Promise<{
    returned: number;
    newCount: number;
    seen: string[];
    nodes: MeshCoreDiscoveredNode[];
  }> {
    const empty = { returned: 0, newCount: 0, seen: [] as string[], nodes: [] as MeshCoreDiscoveredNode[] };
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Node discovery requires Companion firmware');
      return empty;
    }
    if (!this.connected) {
      return empty;
    }
    this.requireTransmit();
    // 32-bit correlation tag so responses can be matched to this request.
    const tag = Math.floor(Math.random() * 0xffffffff) >>> 0;
    this.activeDiscovery = { seen: new Set(), returned: 0, newCount: 0, nodes: new Map() };
    try {
      const response = await this.sendBridgeCommand('discover_nodes', { filter, tag }, 15000);
      if (!response.success) {
        logger.warn(`[MeshCore] discover_nodes failed (filter=0x${filter.toString(16)}): ${response.error}`);
        return empty;
      }
      logger.debug(
        `[MeshCore] Node discovery sent (filter=0x${filter.toString(16)}, tag=${tag}); ` +
        `collecting for ${windowMs}ms`,
      );
      await new Promise<void>(resolve => setTimeout(resolve, windowMs));
      const result: {
        returned: number;
        newCount: number;
        seen: string[];
        nodes: MeshCoreDiscoveredNode[];
      } = {
        returned: this.activeDiscovery.returned,
        newCount: this.activeDiscovery.newCount,
        nodes: [],
        // Snapshot the public keys that responded to this sweep (insertion
        // order = arrival order) so callers like discoverRegions() can target
        // only the current 0-hop set (#3743).
        seen: [...this.activeDiscovery.seen],
      };
      logger.debug(`[MeshCore] Node discovery complete: ${result.returned} returned, ${result.newCount} new`);

      // #3820: a NODE_DISCOVER_RESP carries no name, and the device's contact
      // record stays nameless until the repeater adverts — which a zero-hop
      // repeater may do only rarely (observed: >30 min). When the caller opts in
      // (the user-facing "Discover" action), actively pull each discovered
      // repeater/room-server's name now via an unauthenticated ANON_REQ OWNER, so
      // names populate in seconds instead of waiting on an advert. Skipped for
      // the internal region-discovery sweep, which has its own per-repeater pass.
      if (fetchNames) {
        for (const publicKey of result.seen) {
          const contact = this.contacts.get(publicKey);
          const isRepeaterish =
            contact?.advType === MeshCoreDeviceType.REPEATER ||
            contact?.advType === MeshCoreDeviceType.ROOM_SERVER;
          if (isRepeaterish && !contact?.advName) {
            await this.fetchOwnerName(publicKey);
          }
        }
      }

      // Resolve names last: the burst itself carries none, and the ANON_REQ
      // OWNER pass above is what fills them in (#4516). `nodes` may be empty
      // while `returned` is non-zero only if a response arrived without a key,
      // which the handler already rejects.
      result.nodes = [...(this.activeDiscovery?.nodes.values() ?? [])].map(n => {
        const contact = this.contacts.get(n.publicKey);
        return {
          ...n,
          name: contact?.advName || contact?.name || null,
          advType: n.advType ?? contact?.advType ?? null,
        };
      });

      return result;
    } catch (error) {
      logger.error('[MeshCore] discoverNodes threw:', error);
      return empty;
    } finally {
      this.activeDiscovery = null;
    }
  }

  /**
   * Fetch a repeater/room-server's node name WITHOUT admin login (#3820), via an
   * unauthenticated ANON_REQ OWNER (firmware simple_repeater `handleAnonOwnerReq`
   * returns `node_name\nowner_info`). The firmware OWNER branch only answers a
   * DIRECT-routed request, so — exactly like discoverRegions (#3743) — we install
   * a zero-hop direct out_path first (the discovered node is a direct neighbour).
   * On success the name is written onto the contact and broadcast. Best-effort:
   * any failure (timeout, no reply, non-repeater) is swallowed with a debug log,
   * since the passive advert path (refresh on advert) remains as a fallback.
   */
  async fetchOwnerName(publicKey: string): Promise<string | null> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    this.requireTransmit();
    try {
      // Install a zero-hop direct out_path so the ANON_REQ routes direct instead
      // of flooding into the void (firmware drops flooded OWNER reqs). Best-effort
      // and quick; the real success signal is the request_owner reply below.
      const routed = await this.setContactOutPath(publicKey, new Uint8Array(0), 1, 3000);
      if (!routed.ackConfirmed) {
        logger.debug(`[MeshCore:${this.sourceId}] set_out_path ack not seen for ${publicKey.substring(0, 12)}… (route likely applied); proceeding`);
      }
      const resp = await this.sendBridgeCommand('request_owner', { public_key: publicKey }, 15_000);
      if (!resp.success) {
        logger.debug(`[MeshCore:${this.sourceId}] owner request to ${publicKey.substring(0, 12)}… returned an error: ${resp.error}`);
        return null;
      }
      const name = typeof resp.data?.name === 'string' ? resp.data.name.trim() : '';
      if (!name) return null;
      const existing = this.contacts.get(publicKey) ?? { publicKey };
      const updated: MeshCoreContact = {
        ...existing,
        publicKey,
        advName: name,
        lastSeen: Date.now(),
      };
      this.contacts.set(publicKey, updated);
      void this.persistContact(updated);
      this.emit('contacts_updated', { sourceId: this.sourceId, contact: updated });
      dataEventEmitter.emitMeshCoreContactUpdated(updated, this.sourceId);
      logger.debug(`[MeshCore:${this.sourceId}] Owner-name fetched for ${publicKey.substring(0, 16)}…: "${name}" (#3820)`);
      return name;
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] owner-name fetch failed for ${publicKey.substring(0, 12)}…: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Whether this node currently answers inbound discovery requests (is
   * discoverable by others). Reads the persisted per-source preference.
   */
  async getRespondToDiscovery(): Promise<boolean> {
    return (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreRespondToDiscovery')) === 'true';
  }

  /**
   * Enable/disable answering inbound discovery requests. Persists the per-source
   * preference and applies it to the live backend (companion-only — repeaters
   * already self-respond in firmware).
   */
  async setRespondToDiscovery(enabled: boolean): Promise<void> {
    await databaseService.settings.setSourceSetting(this.sourceId, 'meshcoreRespondToDiscovery', enabled ? 'true' : 'false');
    this.nativeBackend?.setRespondToDiscovery(enabled);
    logger.info(`[MeshCore:${this.sourceId}] Discovery responder ${enabled ? 'enabled' : 'disabled'}`);
  }

  /** True when this source is configured strictly receive-only (#4547). */
  isReceiveOnly(): boolean {
    return this.receiveOnly;
  }

  /**
   * Whether this source may put energy on the radio. Sync, no DB access —
   * mirrors MeshtasticManager.canTransmit() (meshtasticManager.ts:9141) so
   * per-command guards and the sync computeSourceRadioSummary can both use it.
   */
  canTransmit(): boolean {
    return !this.receiveOnly;
  }

  /**
   * Apply a new receive-only value. Logs ONLY on a state change (info), never
   * per tick. Pushes the value into the native backend so chokepoint B
   * (handleDiscoverRequest) sees it too.
   */
  setReceiveOnly(enabled: boolean): void {
    const prev = this.receiveOnly;
    this.receiveOnly = enabled;
    this.nativeBackend?.setReceiveOnly(enabled);
    if (prev !== enabled) {
      logger.info(enabled
        ? `🚫 [MeshCore:${this.sourceId}] Receive-only mode ON — all transmissions blocked, autonomous senders paused`
        : `📡 [MeshCore:${this.sourceId}] Receive-only mode OFF — transmissions and autonomous senders resume`);
    }
  }

  /**
   * Re-read `meshcoreReceiveOnly` from the DB and apply it. On read failure the
   * PREVIOUS cached value is retained — a transient DB error must never silently
   * re-enable transmission on a source the user configured receive-only.
   */
  async refreshReceiveOnly(): Promise<boolean> {
    try {
      const raw = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreReceiveOnly');
      this.setReceiveOnly(raw === 'true');
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Failed to read meshcoreReceiveOnly, keeping cached value (${this.receiveOnly}):`, err);
    }
    return this.receiveOnly;
  }

  /** Throw the shared TxDisabledError when this source is receive-only. */
  private requireTransmit(): void {
    if (!this.canTransmit()) throw new TxDisabledError(MESHCORE_RECEIVE_ONLY_MESSAGE);
  }

  /**
   * The per-source default MeshCore region/scope (#3667). Applied to all
   * originated flood traffic that has no channel-specific scope. Empty string
   * means unscoped (legacy null '*' region).
   */
  async getDefaultScope(): Promise<string> {
    return ((await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreDefaultScope')) ?? '').trim();
  }

  /**
   * Set the per-source default region/scope. Pass '' to clear (unscoped).
   * Stored without a leading '#'. Invalidates the cached device flood scope so
   * the next send re-asserts under the new default.
   */
  async setDefaultScope(scope: string): Promise<string> {
    const normalized = (scope || '').trim().replace(/^#/, '');
    await databaseService.settings.setSourceSetting(this.sourceId, 'meshcoreDefaultScope', normalized);
    this.activeFloodScope = undefined;
    void this.refreshKnownScopes();
    logger.info(`[MeshCore:${this.sourceId}] Default scope set to ${normalized || '(unscoped)'}`);
    return normalized;
  }

  /**
   * The per-source default MeshCore path hash size (#4945): 1, 2, or 3 bytes.
   * Controls the width the companion firmware stamps on every outgoing flood's
   * path. Wider hashes cut path/loop-table collisions on larger meshes. Default
   * 1 (firmware default, backwards-compatible). Unset/invalid → 1.
   */
  async getDefaultPathHashSize(): Promise<1 | 2 | 3> {
    const raw = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreDefaultPathHashSize');
    const n = Number(raw);
    return n === 2 || n === 3 ? n : 1;
  }

  /**
   * Set the per-source default path hash size AND push it to the companion's
   * persistent NodePrefs (CMD_SET_PATH_HASH_MODE=61) so it takes effect at once.
   */
  async setDefaultPathHashSize(size: number): Promise<1 | 2 | 3> {
    const clamped: 1 | 2 | 3 = size === 2 || size === 3 ? size : 1;
    await databaseService.settings.setSourceSetting(this.sourceId, 'meshcoreDefaultPathHashSize', String(clamped));
    await this.applyDefaultPathHashSize(clamped);
    logger.info(`[MeshCore:${this.sourceId}] Default path hash size set to ${clamped} byte(s)`);
    return clamped;
  }

  /**
   * Push the configured default path hash size to the device (Companion/native
   * only — it is a companion NodePrefs setting). Best-effort: a device that
   * rejects it (e.g. firmware too old to know CMD 61) is logged, never thrown,
   * so it can't block connect or a settings save.
   */
  private async applyDefaultPathHashSize(size?: 1 | 2 | 3): Promise<void> {
    if (!this.nativeBackend) return;
    const width = size ?? await this.getDefaultPathHashSize();
    try {
      // Local serial command, no RF. Short timeout: a device that never answers
      // must not hold up connect (this is awaited before the Virtual Node starts).
      const resp = await this.sendBridgeCommand('set_path_hash_mode', { size: width }, 5000);
      if (!resp.success) throw new Error(resp.error || 'set_path_hash_mode failed');
      this.sendPathHashSize = width;
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Could not apply default path hash size ${width}: ${(err as Error).message}`);
      // The device kept its own mode: learn it so the Virtual Node can still
      // label our sends (#6441).
      this.sendPathHashSize = await this.readDevicePathHashSize();
    }
  }

  /**
   * The hop-hash width the device floods with, read from DeviceInfo (#6441).
   * `path_hash_mode` 0-2 maps to 1-3 bytes. Firmware older than protocol v10
   * does not report it and only sends 1-byte hashes. Null when unknown.
   */
  private async readDevicePathHashSize(): Promise<1 | 2 | 3 | null> {
    try {
      const info = await this.deviceQuery();
      if (!info) return null;
      const mode = info.pathHashMode;
      if (mode === 0 || mode === 1 || mode === 2) return (mode + 1) as 1 | 2 | 3;
      if (mode === undefined && typeof info.firmwareVer === 'number' && info.firmwareVer < 10) return 1;
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Hop-hash width (1-3 bytes) the node stamps on its own floods, or null while
   * unknown (#6441). Used by the Virtual Node to encode MeshMonitor's own
   * channel sends as "0 hops" at this width.
   */
  getSendPathHashSize(): 1 | 2 | 3 | null {
    return this.sendPathHashSize;
  }

  /**
   * Rebuild the {@link knownScopes} cache from this source's per-channel scopes,
   * the default scope, and the global saved-regions catalog (#3742 Phase 2,
   * #3829). Best-effort: a failure leaves the previous cache in place and never
   * breaks the message stream.
   */
  private async refreshKnownScopes(): Promise<void> {
    try {
      const names = new Set<string>();
      const channels = await databaseService.channels.getAllChannels(this.sourceId);
      for (const ch of channels) {
        const s = (ch.scope ?? '').trim();
        if (s) names.add(s);
      }
      const def = (await this.getDefaultScope()).trim();
      if (def) names.add(def);
      // Include the global saved-regions catalog so users who add a region there
      // see it resolved in inbound messages even if it isn't the default scope
      // or a per-channel scope (#3829).
      const savedRegions = await databaseService.savedRegions.getAllAsync();
      for (const region of savedRegions) {
        const s = (region.name ?? '').trim();
        if (s) names.add(s);
      }
      this.knownScopes = names;
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] refreshKnownScopes failed: ${(err as Error).message}`);
    }
  }

  /**
   * Trigger a scope-cache rebuild on this manager. Call whenever the global
   * saved-regions catalog changes, since those names feed into scope resolution
   * for inbound messages (#3829).
   */
  notifySavedRegionsChanged(): void {
    void this.refreshKnownScopes();
  }

  /**
   * Discover the region/scope names served by nearby repeaters (#3667 phase 3,
   * refined in #3743).
   *
   * Rather than querying every repeater ever seen (including far-away ones that
   * just waste a 20s timeout), this first runs a 0-hop discovery sweep and only
   * queries the repeaters / room-servers that answered it, in arrival order. If
   * the first sweep finds no 0-hop repeaters it retries once (a repeater may
   * have been busy); if the retry is also empty it returns `noZeroHopRepeaters`
   * so the caller can tell the user, rather than silently querying everyone.
   *
   * Region queries are issued sequentially: the firmware's per-request `tag`
   * only arrives on the `Sent` ack, so overlapping requests could cross-match
   * replies. The wildcard `*` (null region) is filtered out — it isn't a
   * selectable scope. Repeaters that don't answer in time are skipped.
   */
  async discoverRegions(): Promise<{
    regions: string[];
    perRepeater: Array<{ publicKey: string; name: string; regions: string[] }>;
    noZeroHopRepeaters?: boolean;
  }> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      return { regions: [], perRepeater: [] };
    }
    this.requireTransmit();

    // 1. Run a 0-hop discovery sweep and resolve it to the subset of known
    //    repeater/room-server contacts that answered, ordered by arrival.
    //    Repeaters (2) + room servers (3) → filter bitmask 0x0C.
    const REPEATER_FILTER =
      (1 << MeshCoreDeviceType.REPEATER) | (1 << MeshCoreDeviceType.ROOM_SERVER);
    const sweepZeroHopRepeaters = async () => {
      const { seen } = await this.discoverNodes(REPEATER_FILTER, 8000);
      if (seen.length === 0) return [];
      const order = new Map(seen.map((k, i) => [k, i]));
      return [...this.contacts.values()]
        .filter(
          (c) =>
            (c.advType === MeshCoreDeviceType.REPEATER ||
              c.advType === MeshCoreDeviceType.ROOM_SERVER) &&
            order.has(c.publicKey),
        )
        .sort((a, b) => (order.get(a.publicKey)! - order.get(b.publicKey)!));
    };

    // First attempt; on an empty result retry once before giving up (#3743).
    let repeaters = await sweepZeroHopRepeaters();
    if (repeaters.length === 0) {
      logger.debug(`[MeshCore:${this.sourceId}] No 0-hop repeaters on first sweep; retrying once`);
      repeaters = await sweepZeroHopRepeaters();
    }
    if (repeaters.length === 0) {
      logger.debug(`[MeshCore:${this.sourceId}] No 0-hop repeaters found after retry`);
      return { regions: [], perRepeater: [], noZeroHopRepeaters: true };
    }

    const perRepeater: Array<{ publicKey: string; name: string; regions: string[] }> = [];
    const all = new Set<string>();
    for (const r of repeaters) {
      try {
        // v1.15+ repeaters answer a regions ANON_REQ only when it arrives via a
        // DIRECT route — firmware simple_repeater `onAnonDataRecv` gates the
        // REGIONS branch on `packet->isRouteDirect()` and silently drops flooded
        // ones (login is the lone flood-exception, which is why admin CLI works
        // but Discover Regions didn't). The companion floods whenever the contact
        // has no installed `out_path` (`sendAnonReq`: out_path_len == 0xFF). Since
        // the 0-hop discovery sweep above only hears DIRECT-range repeaters, each
        // one here is a direct neighbour — install a zero-hop direct out_path so
        // the request routes direct instead of flooding into the void (#3743).
        // Best-effort and quick: the device applies the CMD_ADD_UPDATE_CONTACT
        // write even when its Ok ack is lost in the post-sweep radio chatter
        // (meshcore.js resolves on Ok, so it reports a timeout while the route
        // is in fact installed). The real success signal is the request_regions
        // reply below, so use a short window and don't alarm on a missed ack.
        const routed = await this.setContactOutPath(r.publicKey, new Uint8Array(0), 1, 3000);
        if (!routed.ackConfirmed) {
          logger.debug(`[MeshCore:${this.sourceId}] set_out_path ack not seen for ${r.publicKey.substring(0, 12)}… (route still likely applied); proceeding`);
        }
        const resp = await this.sendBridgeCommand('request_regions', { public_key: r.publicKey }, 20_000);
        if (!resp.success) {
          logger.debug(`[MeshCore:${this.sourceId}] regions request to ${r.publicKey.substring(0, 12)}… returned an error: ${resp.error}`);
          continue;
        }
        const regions: string[] = (Array.isArray(resp.data?.regions) ? resp.data.regions : [])
          .map((x: unknown) => String(x).trim())
          .filter((x: string) => x.length > 0 && x !== '*');
        perRepeater.push({ publicKey: r.publicKey, name: r.name || r.advName || r.publicKey.substring(0, 12), regions });
        regions.forEach((x) => all.add(x));
      } catch (err) {
        logger.debug(`[MeshCore:${this.sourceId}] regions request to ${r.publicKey.substring(0, 12)}… failed: ${(err as Error).message}`);
      }
    }
    return { regions: [...all].sort((a, b) => a.localeCompare(b)), perRepeater };
  }

  /**
   * Trace the cached forwarding path to a contact, collecting per-hop SNR.
   * The contact must have a known `outPath`; trace path sends a diagnostic
   * packet along that exact route and each repeater appends its received
   * SNR. Returns the per-hop SNR array plus the final-hop SNR, or `null`
   * on failure (no path, timeout, not Companion).
   */
  async traceContactPath(publicKey: string, opts: { autoReturn?: boolean; hashBytes?: 1 | 2; origin?: MeshCoreTraceRunOrigin } = {}): Promise<MeshCoreTracePathResult | null> {
    const outcome = await this.traceContactPathDetailed(publicKey, opts);
    if (!outcome.ok) return null;
    return { hops: outcome.hops, lastSnr: outcome.lastSnr, path: outcome.path };
  }

  /**
   * {@link traceContactPath}, but a failure says whether the trace timed out
   * and how long we waited (#5588). The wait follows the firmware's own
   * estimate (constants/meshcoreFirmwareTimeout.ts). One trace goes out per
   * call; a timeout is never retried here.
   */
  async traceContactPathDetailed(publicKey: string, opts: { autoReturn?: boolean; hashBytes?: 1 | 2; origin?: MeshCoreTraceRunOrigin } = {}): Promise<MeshCoreTracePathOutcome> {
    const failed: MeshCoreTracePathOutcome = { ok: false, reason: 'failed' };
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Trace-path requires Companion firmware');
      return failed;
    }
    if (!this.connected) {
      return failed;
    }
    this.requireTransmit();
    const contact = this.contacts.get(publicKey);
    const targetForwards =
      contact?.advType === MeshCoreDeviceType.REPEATER || contact?.advType === MeshCoreDeviceType.ROOM_SERVER;
    let tracedHops: string[];
    let hashBytes: 1 | 2 | 3;
    if (contact && contact.pathLen === 0) {
      // Direct neighbour (#5914): there is no out_path to walk, so the trace
      // is the single hop through the target's own hash. The target appends
      // its SNR and repeats it, and we hear that repeat, so one hop gives both
      // directions. Only repeaters and room servers forward traces; a
      // companion drops them unless its repeat setting is on, so we'd wait
      // out the timeout for nothing.
      if (!targetForwards) {
        logger.warn(`[MeshCore] Trace-path: ${publicKey.substring(0, 16)}… is a direct neighbour that does not forward traces (not a repeater or room server)`);
        return failed;
      }
      const defaultWidth = await this.getDefaultPathHashSize();
      // Trace-path hops are 1 or 2 bytes (#4786); a 3-byte default falls back to 1.
      hashBytes = opts.hashBytes ?? (defaultWidth === 2 ? 2 : 1);
      tracedHops = [hopByteForKey(publicKey, hashBytes)];
    } else {
      if (!contact?.outPath || contact.pathLen == null || contact.pathLen < 0) {
        logger.warn(`[MeshCore] Trace-path: no known path for ${publicKey.substring(0, 16)}…`);
        return failed;
      }
      let pathHops = parsePathHops(contact.outPath);
      if (pathHops.length === 0) {
        logger.warn(`[MeshCore] Trace-path: cached path for ${publicKey.substring(0, 16)}… is empty or malformed`);
        return failed;
      }
      hashBytes = pathHashBytesOf(pathHops);
      if (pathHops.some((h) => h.length !== hashBytes * 2)) {
        logger.warn(`[MeshCore] Trace-path: cached path for ${publicKey.substring(0, 16)}… has mixed-width hops, aborting`);
        return failed;
      }
      // Caller-chosen hop width (#5723). The cached path is a list of key
      // prefixes, so narrowing is a truncation, but widening needs each hop's
      // full key: it works only when every hop matches exactly one contact.
      if (opts.hashBytes !== undefined && opts.hashBytes !== hashBytes) {
        const rewidthed = rewidthPathHops(pathHops, opts.hashBytes, [...this.contacts.keys()]);
        if (!rewidthed) {
          logger.warn(`[MeshCore] Trace-path: cannot send ${publicKey.substring(0, 16)}…'s ${hashBytes}-byte path as ${opts.hashBytes}-byte hops (a hop does not match exactly one contact)`);
          return { ok: false, reason: 'failed' };
        }
        pathHops = rewidthed;
        hashBytes = opts.hashBytes;
      }
      // CMD_SEND_TRACE_PATH's flags byte only encodes power-of-two hop widths
      // (device: `1 << (flags & 0x03)`), so 1- and 2-byte hops are
      // representable but the 3-byte width MeshMonitor also supports elsewhere
      // is not (#4786).
      if (hashBytes !== 1 && hashBytes !== 2) {
        logger.warn(`[MeshCore] Trace-path: ${hashBytes}-byte hop hash width for ${publicKey.substring(0, 16)}… is not supported by the device's trace-path command (only 1 or 2 bytes/hop)`);
        return failed;
      }
      // Auto return path (#5485): bring the trace back along the same route so
      // the initiator hears it end and gets per-direction SNRs. Repeaters and
      // room servers forward traces, so loop through the target; a companion
      // drops them unless its repeat setting is on, so turn at the last repeater.
      // Off unless the caller asks, so scheduled automation traces keep their
      // one-way airtime.
      tracedHops = buildTracePathHops(pathHops, publicKey, hashBytes, {
        autoReturn: opts.autoReturn === true,
        targetForwards,
      });
    }
    // Expand each hop token into its constituent bytes so multi-byte hops
    // (e.g. "a3f2") yield [0xa3, 0xf2] rather than being truncated to a
    // single byte by parseInt. 1-byte paths are unaffected.
    const pathBytes = Uint8Array.from(
      tracedHops.flatMap((tok) => {
        const bytes: number[] = [];
        for (let i = 0; i + 2 <= tok.length; i += 2) {
          bytes.push(parseInt(tok.slice(i, i + 2), 16));
        }
        return bytes;
      }),
    );
    // The tag is chosen here (not in the backend) so the attempt can be logged
    // before the reply (#6276). It is the same 4 random bytes the backend used
    // to draw; nothing extra goes on air.
    const traceTag = Math.floor(Math.random() * 0x1_0000_0000);
    await this.recordTraceRunPending(traceTag, publicKey, tracedHops.join(''), hashBytes, opts);
    try {
      const response = await this.sendBridgeCommand('trace_path', {
        path: pathBytes,
        path_hash_bytes: hashBytes,
        tag: traceTag,
      }, MESHCORE_TRACE_BRIDGE_TIMEOUT_MS);
      if (!response.success) {
        if (response.data?.timed_out === true) {
          const waitMs = Number(response.data.wait_ms) || 0;
          const suggestedTimeoutMs = Number(response.data.suggested_timeout_ms) || 0;
          logger.info(`[MeshCore] trace_path to ${publicKey.substring(0, 16)}… got no reply within ${waitMs}ms (firmware estimate ${suggestedTimeoutMs}ms)`);
          void this.settleTraceRun(traceTag, 'timeout');
          return { ok: false, reason: 'timeout', waitMs, suggestedTimeoutMs };
        }
        logger.warn(`[MeshCore] trace_path failed for ${publicKey}: ${response.error}`);
        void this.settleTraceRun(traceTag, 'failed');
        return failed;
      }
      const d = response.data ?? {};
      const snrs: number[] = d.pathSnrs ?? [];
      // Per-hop SNRs travel the wire as int8 of (SNR*4) but reach us as
      // UNSIGNED bytes: meshcore.js decodes lastSnr with readInt8()/4 yet
      // pathSnrs with a plain readBytes(), and the native backend passes those
      // straight through. Sign-extend before scaling, or a -6 dB hop reads
      // back as +62.5 dB. (lastSnr below is already signed and scaled.)
      const hops = snrs.map((raw: number, i: number) => ({
        index: i,
        snr: ((raw << 24) >> 24) / 4,
      }));
      const lastSnr: number = d.lastSnr ?? 0;
      logger.debug(`[MeshCore] Trace path to ${publicKey.substring(0, 16)}… via ${tracedHops.join(',')}: ${hops.length} hops, lastSnr=${lastSnr}`);
      this.notifyTraceResult(
        contact,
        publicKey,
        formatMeshCoreTraceRoute(hops, tracedHops, lastSnr, [...this.contacts.values()], { autoReturn: opts.autoReturn === true }),
        MeshCoreManager.isAutomaticTraceOrigin(opts.origin),
      );
      void this.settleTraceRun(traceTag, 'answered');
      return { ok: true, hops, lastSnr, path: tracedHops };
    } catch (error) {
      logger.error('[MeshCore] traceContactPathDetailed threw:', error);
      void this.settleTraceRun(traceTag, 'failed');
      return failed;
    }
  }

  /**
   * Log a trace attempt as `pending` just before its frame is sent (#6276).
   * A trace that never reaches the radio (no path, disconnected) is not logged,
   * the way Meshtastic records only traceroutes that were sent. A logging
   * failure never blocks or changes the trace.
   */
  private async recordTraceRunPending(
    traceTag: number,
    targetPublicKey: string,
    pathHex: string,
    hashBytes: number,
    opts: { autoReturn?: boolean; origin?: MeshCoreTraceRunOrigin },
  ): Promise<void> {
    try {
      await databaseService.meshcoreTraceRuns.insertPending({
        sourceId: this.sourceId,
        traceTag,
        authCode: 0,
        targetPublicKey,
        pathHex,
        hashBytes,
        autoReturn: opts.autoReturn === true,
        origin: opts.origin ?? 'manual',
        sentAt: Date.now(),
      });
      void meshcoreTraceIngestService.pruneIfDue(this.sourceId, Date.now());
    } catch (error) {
      logger.warn(`[MeshCore:${this.sourceId}] Failed to log trace attempt:`, error);
    }
  }

  /** Settle a logged trace attempt. Never throws. */
  private async settleTraceRun(traceTag: number, status: 'answered' | 'timeout' | 'failed'): Promise<void> {
    try {
      await databaseService.meshcoreTraceRuns.complete(this.sourceId, traceTag, 0, status, Date.now());
    } catch (error) {
      logger.warn(`[MeshCore:${this.sourceId}] Failed to settle trace attempt:`, error);
    }
  }

  /**
   * Once per process and source: a `pending` run from before this process
   * started can never be answered (the wait died with it), so mark it a timeout.
   */
  private async sweepStaleTraceRuns(): Promise<void> {
    if (sweptTraceRunSources.has(this.sourceId)) return;
    sweptTraceRunSources.add(this.sourceId);
    try {
      const n = await databaseService.meshcoreTraceRuns.sweepStalePending(this.sourceId, PROCESS_START_MS, Date.now());
      if (n > 0) logger.info(`[MeshCore:${this.sourceId}] Marked ${n} unfinished trace attempt(s) from before startup as timed out`);
    } catch (error) {
      logger.debug(`[MeshCore:${this.sourceId}] trace attempt sweep failed:`, error);
    }
  }

  /**
   * Trace an explicit path (raw hop hashes) and return the raw SNR results
   * (issue #3904). Unlike {@link traceContactPath}, which looks up a contact's
   * saved out-path by public key, this takes the path bytes directly — used by
   * the Virtual Node to forward an app's SendTracePath frame, which carries its
   * own path (and its own tag, which the caller echoes back in the push).
   * `lastSnr` is returned already divided by 4 (dB), matching traceContactPath.
   */
  async tracePathRaw(
    path: Uint8Array,
  ): Promise<{ pathSnrs: number[]; lastSnr: number; pathLen: number; flags: number } | null> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    if (!this.connected) return null;
    if (!path || path.length === 0) return null;
    this.requireTransmit();
    try {
      // No sendWithDefaultScope wrapper (unlike requestRemoteTelemetryRaw): a
      // trace follows the explicit path it is given rather than flooding on an
      // unknown route, so it does not need the default flood scope asserted
      // first. Mirrors traceContactPath, which also calls the bridge directly.
      const response = await this.sendBridgeCommand('trace_path', { path }, MESHCORE_TRACE_BRIDGE_TIMEOUT_MS);
      if (!response.success) {
        logger.warn(`[MeshCore:${this.sourceId}] tracePathRaw failed: ${response.error}`);
        return null;
      }
      this.recordMeshTx();
      const d = response.data ?? {};
      return {
        pathSnrs: Array.isArray(d.pathSnrs) ? (d.pathSnrs as number[]) : [],
        lastSnr: typeof d.lastSnr === 'number' ? d.lastSnr : 0,
        pathLen: typeof d.pathLen === 'number' ? d.pathLen : path.length,
        flags: typeof d.flags === 'number' ? d.flags : 0,
      };
    } catch (error) {
      logger.error('[MeshCore] tracePathRaw threw:', error);
      return null;
    }
  }

  /**
   * Zero-hop ping ("Ping [zero hops]" in the MeshCore phone app) — issue #4393.
   *
   * Sends a TRACE packet (companion command `SendTracePath`, opcode 36, via the
   * `trace_path` bridge command) whose path is a single 1-byte hop hash: the
   * first byte of the target's public key. The firmware's TRACE handler
   * (`Mesh::onRecvPacket`, MeshCore `src/Mesh.cpp`) only forwards the frame when
   *   - it arrives route-direct (zero hops so far), AND
   *   - the node's own identity hash matches the next path byte, AND
   *   - `allowPacketForward()` is true.
   * So a reply proves the target heard us with NO intermediate repeater: exactly
   * the "is this node in direct RF range?" test the requester asked for.
   *
   * Caveat (documented, not worked around): `allowPacketForward()` is false on
   * plain Companion firmware, so only repeaters / room servers (and any node
   * with transport enabled) can answer a trace. Pinging a companion contact
   * times out even when it is in range.
   *
   * Unlike {@link traceContactPath} this deliberately ignores the contact's
   * cached `out_path` — the whole point is to bypass the learned multi-hop route
   * and test the direct link.
   */
  async pingContactZeroHop(publicKey: string): Promise<ZeroHopPingResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      return {
        ok: false,
        reason: 'not-companion',
        error: 'Zero-hop ping requires MeshCore Companion firmware.',
      };
    }
    if (!this.connected) {
      return { ok: false, reason: 'disconnected', error: 'Source is disconnected.' };
    }
    if (!/^[0-9a-fA-F]{64}$/.test(publicKey)) {
      return { ok: false, reason: 'unknown-contact', error: 'Invalid public key.' };
    }
    const contact = this.contacts.get(publicKey);
    if (!contact) {
      return {
        ok: false,
        reason: 'unknown-contact',
        error: 'Contact is not known to this source.',
      };
    }
    this.requireTransmit();

    // MeshCore path hashes are the leading byte(s) of the node's public key
    // (`Identity::isHashMatch`). meshcore.js sends SendTracePath with flags=0,
    // i.e. path hash size 1 (firmware reads the hash width from flags & 0x03),
    // so a zero-hop path is exactly one byte.
    const hopByte = parseInt(publicKey.slice(0, 2), 16);
    const path = Uint8Array.from([hopByte]);
    const hopHash = publicKey.slice(0, 2).toLowerCase();

    const startedAt = Date.now();
    try {
      // The backend bounds the wait from the firmware's own estimate (#5588,
      // constants/meshcoreFirmwareTimeout.ts); the bridge ceiling is only a
      // backstop above that. `extra_timeout` is unused by the native backend.
      const response = await this.sendBridgeCommand(
        'trace_path',
        { path, extra_timeout: 3000 },
        MESHCORE_TRACE_BRIDGE_TIMEOUT_MS,
      );
      if (!response.success) {
        logger.debug(
          `[MeshCore:${this.sourceId}] zero-hop ping to ${hopHash} got no reply: ${response.error}`,
        );
        return {
          ok: false,
          reason: 'no-reply',
          error: 'No reply — the node is not in direct radio range (or does not repeat traces).',
        };
      }
      this.recordMeshTx();
      const rttMs = Date.now() - startedAt;
      const d = response.data ?? {};
      const rawSnrs: number[] = Array.isArray(d.pathSnrs) ? (d.pathSnrs as number[]) : [];
      // Trace SNRs travel the wire as int8 of (SNR*4) but reach us as unsigned
      // bytes, so sign-extend before scaling or -6 dB reads back as +62.5 dB.
      const snrToTarget = rawSnrs.length > 0 ? ((rawSnrs[0] << 24) >> 24) / 4 : null;
      const snrFromTarget = typeof d.lastSnr === 'number' ? d.lastSnr : 0;
      logger.debug(
        `[MeshCore:${this.sourceId}] zero-hop ping ${hopHash} ok: rtt=${rttMs}ms ` +
          `snrToTarget=${snrToTarget ?? 'n/a'} snrFromTarget=${snrFromTarget}`,
      );
      return { ok: true, hopHash, rttMs, snrToTarget, snrFromTarget };
    } catch (error) {
      logger.error('[MeshCore] pingContactZeroHop threw:', error);
      return {
        ok: false,
        reason: 'no-reply',
        error: 'No reply — the node is not in direct radio range (or does not repeat traces).',
      };
    }
  }

  /**
   * Broadcast the device's saved advert for a contact as a zero-hop frame
   * so nearby nodes can add this contact themselves. Wraps the firmware's
   * CMD_SHARE_CONTACT; the device only retransmits — no local state is
   * mutated, so this method does not touch contacts or meshcore_nodes.
   *
   * Returns `{ ok: true }` on success. On failure `ok` is false and `error`
   * carries an actionable reason (not a Companion, disconnected, device
   * rejected, or no response) so the route and UI can surface it instead of a
   * generic string. The underlying meshcore.js call rejects with no argument
   * on a firmware Err, so the descriptive text is manufactured here / in the
   * native backend rather than read from the device.
   */
  async shareContact(publicKey: string): Promise<ShareContactResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Share-contact requires Companion firmware');
      return { ok: false, error: 'Share contact requires MeshCore Companion firmware.' };
    }
    if (!this.connected) {
      return { ok: false, error: 'Source is disconnected.' };
    }
    this.requireTransmit();
    try {
      // Use a short dedicated timeout (not the 30s default) so a firmware that
      // never acks CMD_SHARE_CONTACT fails fast instead of hanging the request.
      const response = await this.sendBridgeCommand('share_contact', { public_key: publicKey }, 10_000);
      if (!response.success) {
        const raw = response.error ?? '';
        const friendly = /timeout/i.test(raw)
          ? 'Device did not respond to share-contact within 10s — the firmware may not support this command.'
          : raw && raw !== 'undefined'
            ? raw
            : 'Device rejected share-contact — the firmware may not support this command.';
        logger.warn(`[MeshCore] share_contact failed for ${publicKey}: ${friendly}`);
        return { ok: false, error: friendly };
      }
      logger.debug(`[MeshCore] Shared contact ${publicKey.substring(0, 16)}…`);
      return { ok: true };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error('[MeshCore] shareContact threw:', error);
      return { ok: false, error: `Share contact failed: ${msg}` };
    }
  }

  /**
   * Manually push a forwarding route ("out_path") into the device's
   * contact record. Wraps meshcore.js setContactPath via the
   * `set_out_path` bridge command, which preserves all other contact
   * fields and only mutates outPath + outPathLen.
   *
   * Stale hops silently drop direct sends — this is gated by the
   * advanced settings toggle at the route layer.
   *
   * `outPathBytes` must be 0..64 bytes; an empty array sets path-len 0
   * (zero-hop direct), which is distinct from RESET_PATH's
   * OUT_PATH_UNKNOWN sentinel.
   *
   * On success the in-memory contact + meshcore_nodes row are mirrored
   * so the UI reflects the new state without waiting for a PathUpdated
   * push.
   *
   * Returns a tri-state rather than a boolean (#4625). A lost `Ok` ack and a
   * genuine rejection are NOT the same outcome, and collapsing them made the
   * manual "define forwarding path" action report a hard failure for a write
   * the device had actually applied:
   *
   *   { applied: false, ackConfirmed: false }  rejected / not a connected Companion
   *   { applied: true,  ackConfirmed: false }  write landed, ack not seen in time
   *   { applied: true,  ackConfirmed: true  }  acknowledged
   */
  async setContactOutPath(
    publicKey: string,
    outPathBytes: Uint8Array,
    hashBytes: 1 | 2 | 3 = 1,
    timeoutMs: number = 12000,
  ): Promise<SetOutPathResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Set-out-path requires Companion firmware');
      return SET_OUT_PATH_REJECTED;
    }
    if (!this.connected) {
      return SET_OUT_PATH_REJECTED;
    }
    if (outPathBytes.length > 64) {
      logger.warn(`[MeshCore] Set-out-path rejected: ${outPathBytes.length} > 64 bytes`);
      return SET_OUT_PATH_REJECTED;
    }
    if (outPathBytes.length % hashBytes !== 0) {
      logger.warn(`[MeshCore] Set-out-path rejected: ${outPathBytes.length} bytes not a multiple of hashBytes ${hashBytes}`);
      return SET_OUT_PATH_REJECTED;
    }
    try {
      // 12 s is generous for a single serial write; fail fast so the UI
      // doesn't leave the user stuck waiting for an unresponsive device.
      const response = await this.sendBridgeCommand('set_out_path', {
        public_key: publicKey,
        out_path: outPathBytes,
        hash_bytes: hashBytes,
      }, timeoutMs);
      // NOTE: matches on meshcore.js's timeout error text — fragile if the
      // library changes its wording; revisit if a structured error code lands.
      const ackTimedOut = !response.success && !!response.error?.includes('timeout');
      if (!response.success && !ackTimedOut) {
        logger.warn(`[MeshCore] set_out_path rejected for ${publicKey}: ${response.error}`);
        return SET_OUT_PATH_REJECTED;
      }
      if (ackTimedOut) {
        // meshcore.js resolves CMD_ADD_UPDATE_CONTACT on its Ok ack. That ack
        // comes back over the companion link (set_out_path is a SERIAL_ONLY
        // command — it puts nothing on the radio), but a busy device does not
        // always return it inside the 12 s window even though it applied the
        // write (#3743). Fall THROUGH to the mirroring below rather
        // than returning early: returning here left the in-memory contact, the
        // meshcore_nodes row and the UI showing the old path for a write that
        // had landed, so the user saw "failed" and no change (#4625).
        logger.debug(`[MeshCore] set_out_path ack not seen for ${publicKey} (write likely applied; mirroring optimistically)`);
      }
      // Group the flat byte buffer into hashBytes-wide hop tokens so the
      // mirrored outPath string carries the per-hop width (e.g. "a3f2,7f01"
      // for a 2-byte path) and pathLen reflects hop COUNT, not byte count.
      const hopCount = outPathBytes.length / hashBytes;
      const hopTokens: string[] = [];
      for (let i = 0; i + hashBytes <= outPathBytes.length; i += hashBytes) {
        let tok = '';
        for (let j = 0; j < hashBytes; j++) {
          tok += outPathBytes[i + j].toString(16).padStart(2, '0');
        }
        hopTokens.push(tok);
      }
      const hex = hopTokens.join(',');
      const existing = this.contacts.get(publicKey);
      if (existing) {
        // Leave lastSeen alone (#5341): set_out_path is a serial-only write to
        // the companion, not a reception from the node.
        const updated: MeshCoreContact = {
          ...existing,
          outPath: hex,
          pathLen: hopCount,
        };
        this.contacts.set(publicKey, updated);
        void this.persistContact(updated);
        this.emit('contacts_updated', { sourceId: this.sourceId, contact: updated });
        dataEventEmitter.emitMeshCoreContactUpdated(updated, this.sourceId);
      }
      logger.debug(`[MeshCore] Set out_path (${hopCount} hops, ${hashBytes}-byte) for ${publicKey.substring(0, 16)}…`);
      return { applied: true, ackConfirmed: !ackTimedOut };
    } catch (error) {
      logger.error('[MeshCore] setContactOutPath threw:', error);
      return SET_OUT_PATH_REJECTED;
    }
  }

  /**
   * Add a node MeshMonitor knows about (heard via an advert the radio did not
   * store, evicted earlier, or known only from the DB) to the companion's own
   * contact table, so the radio can log in to / query / message it (#5349).
   * Local serial write via CMD_ADD_UPDATE_CONTACT — nothing is transmitted.
   *
   * Full-table policy (the firmware behaviour is in BaseChatMesh.cpp
   * `allocateContactSlot` / companion MyMesh.cpp CMD_ADD_UPDATE_CONTACT):
   *  - Not full: the contact is simply added.
   *  - Full, "overwrite oldest" ON: the firmware evicts the oldest contact
   *    whose favourite bit (flags & 0x01) is CLEAR — never a favourite.
   *  - Full, "overwrite oldest" OFF (or every contact is a favourite): the
   *    firmware refuses with ERR_CODE_TABLE_FULL; nothing changes.
   * So a favourite can only be evicted if MeshMonitor's favourite never
   * reached the device bit. When the table is full (or its capacity can't be
   * read) we therefore:
   *  1. require `confirmFull` (the UI's confirm step), and
   *  2. re-sync MeshMonitor favourites onto the device (refreshContacts →
   *     reconcileDeviceFavorites) and verify every favourite the radio holds
   *     now carries the bit. If any does not, the add is BLOCKED.
   * The added contact carries the favourite bit itself when it is a
   * MeshMonitor favourite. ADV_TYPE_NONE (unknown type) is refused because the
   * firmware's eviction for that type ignores favourites.
   */
  async addContactToDevice(
    publicKey: string,
    opts: {
      confirmFull?: boolean;
      /**
       * Type and name to fall back on when MeshMonitor holds nothing for the
       * key, or holds no type / name (contact-share token import, #6370).
       * What MeshMonitor already knows always wins over the seed.
       */
      seed?: { advType: number; name: string };
    } = {},
  ): Promise<AddContactToDeviceResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { status: 'unavailable' };
    }
    const key = publicKey.toLowerCase();

    // What we know about the node: the live contact first, else the DB row,
    // else the caller's seed.
    const live = this.contacts.get(key);
    const dbNode = await databaseService.meshcore.getNodeByPublicKeyAndSource(key, this.sourceId);
    if (!live && !dbNode && !opts.seed) return { status: 'not_found' };
    const advType = live?.advType
      ?? (dbNode?.advType as MeshCoreDeviceType | null | undefined)
      ?? (opts.seed?.advType as MeshCoreDeviceType | undefined)
      ?? null;
    if (advType === null || advType < 1 || advType > 4) return { status: 'unknown_type' };
    const name = live?.advName || live?.name || dbNode?.name || opts.seed?.name || '';
    const latitude = live?.latitude ?? dbNode?.latitude ?? null;
    const longitude = live?.longitude ?? dbNode?.longitude ?? null;
    const isFavorite = dbNode?.isFavorite === true;

    const table = await this.sendBridgeCommand('has_contact', { public_key: key });
    if (!table.success || !table.data) {
      return { status: 'failed', error: table.error || 'Could not read the radio contact list' };
    }
    if (table.data.on_device === true) {
      await this.markContactOnDevice(key, true);
      return { status: 'already_on_device' };
    }

    const count = typeof table.data.count === 'number' ? table.data.count : 0;
    const maxContacts = (await this.deviceQuery())?.maxContacts ?? null;
    const full = maxContacts === null || count >= maxContacts;
    if (full) {
      if (!opts.confirmFull) {
        return { status: 'confirm_full', count, maxContacts };
      }
      // Make sure the firmware's own eviction guard covers every favourite:
      // refreshContacts() re-asserts MeshMonitor favourites onto the device
      // (reconcileDeviceFavorites), then a fresh read VERIFIES the bits —
      // the in-memory mirror is updated optimistically, so it is not proof.
      await this.refreshContacts();
      const verify = await this.sendBridgeCommand('get_contacts', {});
      if (!verify.success || !Array.isArray(verify.data)) {
        return { status: 'failed', error: 'Could not verify favourite protection on the radio' };
      }
      const deviceFav = new Map<string, boolean>(
        (verify.data as Array<{ public_key: string; favorite?: boolean }>).map((c) => [
          String(c.public_key).toLowerCase(),
          c.favorite === true,
        ]),
      );
      const favKeys = (await databaseService.meshcore.getNodesBySource(this.sourceId))
        .filter((n) => n.isFavorite === true)
        .map((n) => n.publicKey.toLowerCase());
      // A favourite the radio doesn't hold can't be evicted; one it holds
      // without the bit could be.
      const unprotected = favKeys.filter((k) => deviceFav.has(k) && deviceFav.get(k) !== true);
      if (unprotected.length > 0) {
        logger.warn(
          `[MeshCore:${this.sourceId}] Add-to-radio blocked: ${unprotected.length} favourite(s) are not ` +
          `protected on the radio and could be evicted from its full contact list`,
        );
        return { status: 'favorites_unprotected', unprotected };
      }
    }

    // Snapshot before the add so an eviction can be reported with a name.
    const beforeAdd = new Map(this.contacts);
    const response = await this.sendBridgeCommand('add_contact', {
      public_key: key,
      adv_type: advType,
      name,
      favorite: isFavorite,
      latitude,
      longitude,
    });
    if (!response.success) {
      if (response.error === MESHCORE_DEVICE_TABLE_FULL) return { status: 'table_full', count, maxContacts };
      return { status: 'failed', error: response.error || 'The radio did not store the contact' };
    }
    const evicted: string[] = Array.isArray(response.data?.evicted) ? response.data.evicted : [];
    logger.info(
      `[MeshCore:${this.sourceId}] Added ${key.substring(0, 12)}… to the radio's contact list` +
      (evicted.length > 0 ? ` (radio evicted ${evicted.length} non-favourite contact(s))` : ''),
    );

    // Mirror the device list, then tell the UI about the added and evicted rows
    // (refreshContacts itself emits no per-contact events).
    await this.refreshContacts();
    await this.markContactOnDevice(key, true);
    for (const k of evicted) {
      const prev = beforeAdd.get(k) ?? { publicKey: k };
      const gone: MeshCoreContact = { ...prev, onDevice: false };
      this.emit('contacts_updated', { sourceId: this.sourceId, contact: gone });
      dataEventEmitter.emitMeshCoreContactUpdated(gone, this.sourceId);
    }
    return {
      status: 'added',
      evicted,
      count: typeof response.data?.count === 'number' ? response.data.count : count + 1,
      maxContacts,
    };
  }

  /**
   * Import a contact from a MeshCore One contact-share token (#6370):
   * `<PUBKEYHEX:type:name>`. The token carries no advert or signature, so the
   * contact is built from key + type + name with a flood (unknown) out-path
   * and written with CMD_ADD_UPDATE_CONTACT through {@link addContactToDevice},
   * which supplies the full-table confirm, favourite protection and
   * already-on-radio handling unchanged.
   *
   * The token is unsigned, so it never overrides what MeshMonitor or the radio
   * already holds: a contact already on the radio keeps its out-path, flags
   * and name (add_contact skips it), and an existing node row keeps its name
   * and type. Only a missing row, or a row with no name / type, takes the
   * token's values.
   *
   * Mesh impact: a local serial/TCP write to the companion only. Nothing is
   * transmitted, and no advert, path discovery, new-node alert or Auto Welcome
   * follows from it (the bulk contact refresh never fires those).
   */
  async importContactFromToken(
    token: { publicKey: string; type: number; name: string },
    opts: { confirmFull?: boolean } = {},
  ): Promise<ImportContactTokenResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { status: 'unavailable' };
    }
    const key = token.publicKey.toLowerCase();
    const selfKey = (this.localNode?.publicKey ?? '').toLowerCase();
    if (key === selfKey) return { status: 'self' };

    // An explicit import is a user re-add: lift any removal tombstone so the
    // contact refresh that follows the add keeps it (#3878).
    this.clearContactTombstone(key);

    const result = await this.addContactToDevice(key, {
      confirmFull: opts.confirmFull === true,
      seed: { advType: token.type, name: token.name },
    });
    if (result.status === 'added' || result.status === 'already_on_device') {
      await this.ensureImportedNodeRow(key, token.type, token.name);
    }
    return result;
  }

  /**
   * Make sure an imported contact has a `meshcore_nodes` row on this source so
   * it shows in the lists (#6370). Fills only what is missing; never renames a
   * known node or changes its type. Writes no Last Heard of its own, since the
   * node was not heard; the contact refresh after the add copies whatever
   * last-modified time the radio stored for it (as for add-to-device). A row
   * with no Last Heard is hidden by the node-age filter until the node is heard.
   */
  private async ensureImportedNodeRow(publicKey: string, advType: number, name: string): Promise<void> {
    try {
      const existing = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, this.sourceId);
      const patch: { publicKey: string; name?: string; advType?: number } = { publicKey };
      if (!existing?.name) patch.name = name;
      if (existing?.advType === null || existing?.advType === undefined) patch.advType = advType;
      if (existing && patch.name === undefined && patch.advType === undefined) return;
      await databaseService.meshcore.upsertNode(patch, this.sourceId);
    } catch (err) {
      logger.warn(
        `[MeshCore:${this.sourceId}] Could not record imported contact ${publicKey.substring(0, 16)}…: ${(err as Error).message}`,
      );
    }
  }

  /** Set a contact's `onDevice` flag and broadcast it (#5349). */
  private async markContactOnDevice(publicKey: string, onDevice: boolean): Promise<void> {
    const existing = this.contacts.get(publicKey);
    if (!existing) return;
    const updated: MeshCoreContact = { ...existing, onDevice };
    this.contacts.set(publicKey, updated);
    this.emit('contacts_updated', { sourceId: this.sourceId, contact: updated });
    dataEventEmitter.emitMeshCoreContactUpdated(updated, this.sourceId);
  }

  /** Single-flight guard for {@link pushContactsToDevice}. */
  private contactPushInFlight = false;

  /**
   * How MeshMonitor's node list lines up with the companion's own contact
   * table (#5502), for the Settings banner. Reads the in-memory mirror and
   * the DB only — no device IO.
   */
  async getDeviceContactSyncStatus(): Promise<DeviceContactSyncStatus> {
    const manual = this.localNode?.manualAddContacts;
    const manualAddContacts = typeof manual === 'number' ? manual : null;
    const dbNodes = await databaseService.meshcore.getNodesBySource(this.sourceId);
    const localKey = (this.localNode?.publicKey ?? '').toLowerCase();
    const localKeys = new Set(
      dbNodes.filter((n) => n.isLocalNode === true).map((n) => n.publicKey.toLowerCase()),
    );
    if (localKey) localKeys.add(localKey);
    const known = this.deviceContactsKnown;
    const onDeviceKeys = new Set<string>();
    let deviceContactCount = 0;
    const appFavs = new Set(
      dbNodes.filter((n) => n.isFavorite === true).map((n) => n.publicKey.toLowerCase()),
    );
    let removableContactCount = 0;
    let keptContactCount = 0;
    for (const c of this.contacts.values()) {
      if (c.onDevice !== true) continue;
      const lower = c.publicKey.toLowerCase();
      onDeviceKeys.add(lower);
      deviceContactCount++;
      if (!known) continue;
      if (c.deviceFavorite === true || appFavs.has(lower)) keptContactCount++;
      else removableContactCount++;
    }
    const missingFavorites = (known ? dbNodes : [])
      .filter((n) => n.isFavorite === true && !localKeys.has(n.publicKey.toLowerCase()))
      .filter((n) => !onDeviceKeys.has(n.publicKey.toLowerCase()))
      .map((n) => ({ publicKey: n.publicKey, name: n.name ?? null }));
    return {
      available: this.deviceType === MeshCoreDeviceType.COMPANION && this.connected,
      manualAddContacts,
      autoAddEnabled: manualAddContacts === null ? null : (manualAddContacts & 0x01) === 0,
      missingFavorites,
      deviceContactCount,
      deviceContactsKnown: known,
      removableContactCount,
      keptContactCount,
    };
  }

  /**
   * Read the companion's auto-add options (#5777): overwrite-oldest, the
   * per-type bits and the max-hops limit. `supported: false` on firmware that
   * does not know commands 58/59. Companion only; local serial read, no RF.
   */
  async getAutoAddConfig(): Promise<{ ok: true; config: AutoAddConfig } | { ok: false; error: string }> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { ok: false, error: 'Auto-add options need a connected Companion radio' };
    }
    const response = await this.sendBridgeCommand('get_autoadd_config', {}, 10_000);
    if (!response.success) return { ok: false, error: response.error || 'Could not read the auto-add options' };
    return { ok: true, config: this.toAutoAddConfig(response.data) };
  }

  /**
   * Change the companion's auto-add options (#5777). Only the fields given
   * change; the backend does the read-modify-write and returns what the radio
   * kept. Local serial write — nothing is transmitted.
   */
  async setAutoAddConfig(patch: AutoAddConfigPatch): Promise<{ ok: true; config: AutoAddConfig } | { ok: false; error: string }> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { ok: false, error: 'Auto-add options need a connected Companion radio' };
    }
    const response = await this.sendBridgeCommand(
      'set_autoadd_config',
      { overwrite_oldest: patch.overwriteOldest, types: patch.types, max_hops: patch.maxHops },
      15_000,
    );
    if (!response.success) return { ok: false, error: response.error || 'The radio did not accept the options' };
    const config = this.toAutoAddConfig(response.data);
    if (config.supported) {
      logger.info(`[MeshCore:${this.sourceId}] Auto-add options set: ${safeJson(config)}`);
    }
    return { ok: true, config };
  }

  private toAutoAddConfig(raw: unknown): AutoAddConfig {
    const data = raw as {
      supported?: boolean;
      overwrite_oldest?: boolean;
      types?: Record<string, boolean | undefined>;
      max_hops?: number;
    } | null | undefined;
    return {
      supported: data?.supported === true,
      overwriteOldest: data?.overwrite_oldest === true,
      types: {
        chat: data?.types?.chat === true,
        repeater: data?.types?.repeater === true,
        room: data?.types?.room === true,
        sensor: data?.types?.sensor === true,
      },
      maxHops: typeof data?.max_hops === 'number' ? data.max_hops : 0,
    };
  }

  /** Single-flight guard for {@link removeNonFavoriteContacts}. */
  private bulkRemoveInFlight = false;

  /**
   * Remove every non-favourite contact from the RADIO's contact table (#5777),
   * one at a time through {@link removeContact} in its `keepNode` form, so
   * MeshMonitor keeps its node rows and history. A contact is kept when it is
   * a favourite on the radio (flags & 0x01) OR in MeshMonitor.
   * Local serial writes only; nothing is transmitted.
   */
  async removeNonFavoriteContacts(): Promise<RemoveNonFavoritesResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { status: 'unavailable' };
    }
    if (this.bulkRemoveInFlight) return { status: 'busy' };
    this.bulkRemoveInFlight = true;
    try {
      const table = await this.sendBridgeCommand('get_contacts', {});
      if (!table.success || !Array.isArray(table.data)) {
        return { status: 'failed', error: table.error || 'Could not read the radio contact list' };
      }
      const rows = table.data as Array<{ public_key: string; flags?: number }>;
      const dbNodes = await databaseService.meshcore.getNodesBySource(this.sourceId);
      const appFavs = new Set(
        dbNodes.filter((n) => n.isFavorite === true).map((n) => n.publicKey.toLowerCase()),
      );
      let removed = 0;
      let kept = 0;
      let failed = 0;
      for (const row of rows) {
        const key = String(row.public_key).toLowerCase();
        const deviceFav = ((typeof row.flags === 'number' ? row.flags : 0) & 0x01) !== 0;
        if (deviceFav || appFavs.has(key)) {
          kept++;
          continue;
        }
        if (await this.removeContact(key, { keepNode: true })) removed++;
        else failed++;
      }
      return { status: 'done', removed, kept, failed, total: rows.length };
    } catch (error) {
      logger.error(`[MeshCore:${this.sourceId}] removeNonFavoriteContacts threw:`, error);
      return { status: 'failed', error: (error as Error).message };
    } finally {
      this.bulkRemoveInFlight = false;
    }
  }

  /**
   * Remove the given contacts from the radio AND MeshMonitor (P7a, #6254: the
   * Security tab's dead-contact bulk delete). One `remove_contact` round-trip
   * per key through {@link removeContact}; when the radio refuses a key, that
   * key falls back to {@link forgetLocalContact} so the row still leaves
   * MeshMonitor. Serial/TCP only; nothing is transmitted over RF. Shares the
   * single-flight guard with {@link removeNonFavoriteContacts}.
   *
   * `unavailable` (not a connected Companion): the caller does the DB-only
   * delete with `forgetLocalContact` itself. Favourite / local-key / ignored
   * exclusions are the caller's job.
   */
  async removeContactsBulk(publicKeys: readonly string[]): Promise<RemoveContactsBulkResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { status: 'unavailable' };
    }
    if (this.bulkRemoveInFlight) return { status: 'busy' };
    this.bulkRemoveInFlight = true;
    try {
      const seen = new Set<string>();
      const keys = publicKeys.filter((k) => {
        const lk = String(k).toLowerCase();
        if (seen.has(lk)) return false;
        seen.add(lk);
        return true;
      });
      const removedFromDevice: string[] = [];
      const removedLocalOnly: string[] = [];
      const failed: string[] = [];
      for (const key of keys) {
        if (await this.removeContact(key)) {
          removedFromDevice.push(key);
        } else if (await this.forgetLocalContact(key)) {
          removedLocalOnly.push(key);
        } else {
          failed.push(key);
        }
      }
      return { status: 'done', removedFromDevice, removedLocalOnly, failed, total: keys.length };
    } finally {
      this.bulkRemoveInFlight = false;
    }
  }

  /**
   * P7a (#6254): feed the radio's own key to the persisted identity tracker.
   * The tracker is edge-triggered, so a change alerts once, even across a
   * reconnect or restart. Best-effort: never breaks connect.
   */
  private async observeOwnIdentity(publicKey: string | null | undefined): Promise<void> {
    try {
      const status = await meshcoreOwnIdentityTracker.observe(this.sourceId, publicKey);
      if (status === 'expected') {
        // P8a #6257 / P9 #6255: a factory reset or key restore announced this. No alert; leave an audit row.
        const key = (publicKey ?? '').trim().toLowerCase();
        await databaseService.auditLogAsync(
          null,
          'meshcore_identity_changed_expected',
          'configuration',
          JSON.stringify({
            sourceId: this.sourceId,
            currentKey: key.slice(0, 8),
            reason: meshcoreOwnIdentityTracker.takeExpectedReason(this.sourceId),
          }),
          null,
        );
        return;
      }
      if (status !== 'changed') return;
      const change = await meshcoreOwnIdentityTracker.getChange(this.sourceId);
      if (!change) return;
      await serverEventNotificationService.notifyOwnKeyChanged(
        this.sourceId,
        this.sourceName,
        change.previousKey.slice(0, 8),
        change.currentKey.slice(0, 8),
      );
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] own-identity check failed: ${(err as Error).message}`);
    }
  }

  /**
   * Turn the companion's auto-add on or off (#5502). Writes bit 0 of
   * NodePrefs.manual_add_contacts (set = manual only). The backend does a
   * read-modify-write so the higher per-type bits, the telemetry modes and
   * the advert location policy that share the SetOtherParams frame are kept.
   * Local serial write — nothing is transmitted.
   */
  async setAutoAddContacts(enabled: boolean): Promise<{ ok: true; manualAddContacts: number; autoAddEnabled: boolean } | { ok: false; error: string }> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { ok: false, error: 'Auto-add needs a connected Companion radio' };
    }
    const response = await this.sendBridgeCommand('set_auto_add_contacts', { enabled });
    if (!response.success || typeof response.data?.manual_add_contacts !== 'number') {
      return { ok: false, error: response.error || 'The radio did not accept the setting' };
    }
    const manualAddContacts: number = response.data.manual_add_contacts;
    await this.refreshLocalNode();
    if (this.localNode) this.localNode.manualAddContacts = manualAddContacts;
    logger.info(`[MeshCore:${this.sourceId}] Auto-add contacts ${enabled ? 'enabled' : 'disabled'} (manual_add_contacts=0x${manualAddContacts.toString(16)})`);
    return { ok: true, manualAddContacts, autoAddEnabled: (manualAddContacts & 0x01) === 0 };
  }

  /**
   * Bulk "Push to radio" (#5502): copy nodes MeshMonitor tracks for this
   * source into the companion's contact table, so the radio can log in to,
   * poll and message them.
   *
   * Order: favourites (newest lastHeard first), then the rest by lastHeard.
   * Never evicts: only the radio's FREE slots (maxContacts − current count)
   * are filled, and the confirm/eviction path of addContactToDevice is never
   * used. If the capacity can't be read, only favourites are pushed, one at a
   * time, stopping at the first table-full refusal or eviction.
   * Excluded: the local node, unknown types (ADV_TYPE_NONE bypasses the
   * firmware's favourite protection), and ignored / blocked nodes (#5408).
   *
   * Mesh impact: local serial writes to the companion (CMD_ADD_UPDATE_CONTACT)
   * only — nothing goes on the air. Writes run one at a time.
   */
  async pushContactsToDevice(opts: { limit?: number } = {}): Promise<PushContactsToDeviceResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { status: 'unavailable' };
    }
    if (this.contactPushInFlight) return { status: 'busy' };
    this.contactPushInFlight = true;
    try {
      return await this.runContactPush(opts.limit);
    } finally {
      this.contactPushInFlight = false;
    }
  }

  private async runContactPush(limit: number | undefined): Promise<PushContactsToDeviceResult> {
    const table = await this.sendBridgeCommand('get_contacts', {});
    if (!table.success || !Array.isArray(table.data)) {
      return { status: 'failed', error: table.error || 'Could not read the radio contact list' };
    }
    const onDevice = new Set<string>(
      (table.data as Array<{ public_key: string }>).map((c) => String(c.public_key).toLowerCase()),
    );
    const maxContacts = (await this.deviceQuery())?.maxContacts ?? null;
    const capacityKnown = typeof maxContacts === 'number' && maxContacts > 0;
    const freeSlotsBefore = capacityKnown ? Math.max(0, (maxContacts as number) - onDevice.size) : null;

    const dbNodes = await databaseService.meshcore.getNodesBySource(this.sourceId);
    const ignored = new Set(
      (await databaseService.getMeshCoreIgnoredNodesAsync(this.sourceId)).map((r) => r.publicKey.toLowerCase()),
    );
    const localKey = (this.localNode?.publicKey ?? '').toLowerCase();

    let alreadyOnDevice = 0;
    const skipped: PushContactsSkipped[] = [];
    const candidates: Array<{ node: DbMeshCoreNode; key: string; advType: number }> = [];
    for (const node of dbNodes) {
      const key = node.publicKey.toLowerCase();
      if (node.isLocalNode === true || key === localKey) continue;
      if (onDevice.has(key)) {
        alreadyOnDevice++;
        continue;
      }
      const name = node.name ?? null;
      if (ignored.has(key)) {
        skipped.push({ publicKey: key, name, reason: 'ignored' });
        continue;
      }
      const live = this.contacts.get(node.publicKey) ?? this.contacts.get(key);
      const advType = live?.advType ?? node.advType ?? null;
      if (advType === null || advType === undefined || advType < 1 || advType > 4) {
        skipped.push({ publicKey: key, name, reason: 'unknown_type' });
        continue;
      }
      candidates.push({ node, key, advType });
    }
    const heard = (n: DbMeshCoreNode): number => (typeof n.lastHeard === 'number' ? n.lastHeard : 0);
    candidates.sort((a, b) => {
      const fa = a.node.isFavorite === true ? 1 : 0;
      const fb = b.node.isFavorite === true ? 1 : 0;
      if (fa !== fb) return fb - fa;
      return heard(b.node) - heard(a.node);
    });

    // Without a capacity reading we can't promise "free slots only", so push
    // favourites only and add them one at a time (see below).
    let queue = capacityKnown ? candidates : candidates.filter((c) => c.node.isFavorite === true);
    let budget = capacityKnown ? (freeSlotsBefore as number) : queue.length;
    if (typeof limit === 'number' && limit >= 0) budget = Math.min(budget, Math.floor(limit));
    queue = queue.slice(0, budget);

    const added: Array<{ publicKey: string; name: string | null }> = [];
    const evicted: string[] = [];
    // Keys with an outcome (added / already there / failed). Every other
    // candidate was not added for lack of room (or the limit).
    const settled = new Set<string>();
    let deviceCount = onDevice.size;
    let error: string | undefined;
    const chunkSize = capacityKnown ? PUSH_CONTACTS_CHUNK : 1;
    for (let i = 0; i < queue.length; i += chunkSize) {
      let chunk = queue.slice(i, i + chunkSize);
      if (capacityKnown) {
        // Re-check the room from the last read: an advert the radio
        // auto-added may have taken a slot since.
        chunk = chunk.slice(0, Math.max(0, (maxContacts as number) - deviceCount));
        if (chunk.length === 0) break;
      }
      const response = await this.sendBridgeCommand(
        'add_contacts',
        {
          contacts: chunk.map(({ node, key, advType }) => {
            const live = this.contacts.get(node.publicKey);
            return {
              public_key: key,
              adv_type: advType,
              name: live?.advName || live?.name || node.name || '',
              favorite: node.isFavorite === true,
              latitude: live?.latitude ?? node.latitude ?? null,
              longitude: live?.longitude ?? node.longitude ?? null,
            };
          }),
        },
        PUSH_CONTACTS_BASE_TIMEOUT_MS + chunk.length * PUSH_CONTACTS_PER_CONTACT_MS,
      );
      if (!response.success || !Array.isArray(response.data?.results)) {
        error = response.error || 'The radio did not answer';
        logger.warn(`[MeshCore:${this.sourceId}] Push to radio: batch failed: ${error}`);
        for (const c of chunk) {
          settled.add(c.key);
          skipped.push({ publicKey: c.key, name: c.node.name ?? null, reason: 'failed' });
        }
        break;
      }
      const byKey = new Map(chunk.map((c) => [c.key, c]));
      let refused = false;
      for (const r of response.data.results as Array<{ public_key: string; status: string }>) {
        const c = byKey.get(String(r.public_key).toLowerCase());
        if (!c) continue;
        const name = c.node.name ?? null;
        if (r.status === 'table_full') refused = true;
        if (r.status === 'table_full' || r.status === 'not_attempted') continue;
        settled.add(c.key);
        if (r.status === 'added') added.push({ publicKey: c.key, name });
        else if (r.status === 'already') alreadyOnDevice++;
        else skipped.push({ publicKey: c.key, name, reason: 'failed' });
      }
      if (typeof response.data.count === 'number') deviceCount = response.data.count;
      const chunkEvicted: string[] = Array.isArray(response.data.evicted) ? response.data.evicted : [];
      evicted.push(...chunkEvicted);
      if (chunkEvicted.length > 0) {
        logger.warn(`[MeshCore:${this.sourceId}] Push to radio: the radio dropped ${chunkEvicted.length} contact(s); stopping`);
      }
      if (refused || chunkEvicted.length > 0) break;
    }
    const notAddedNoRoom = candidates.filter((c) => !settled.has(c.key)).length;

    if (added.length > 0 || evicted.length > 0) {
      // Mirror the device list once (this also re-asserts favourite bits),
      // then tell the UI about each changed row.
      await this.refreshContacts();
      for (const a of added) await this.markContactOnDevice(a.publicKey, true);
      for (const k of evicted) {
        const gone: MeshCoreContact = { ...(this.contacts.get(k) ?? { publicKey: k }), onDevice: false };
        this.emit('contacts_updated', { sourceId: this.sourceId, contact: gone });
        dataEventEmitter.emitMeshCoreContactUpdated(gone, this.sourceId);
      }
    }
    logger.info(
      `[MeshCore:${this.sourceId}] Push to radio: added ${added.length}, already on radio ${alreadyOnDevice}, ` +
      `skipped ${skipped.length}, no room ${notAddedNoRoom}` + (capacityKnown ? '' : ' (capacity unknown: favourites only)'),
    );
    return {
      status: 'done',
      added,
      alreadyOnDevice,
      skipped,
      notAddedNoRoom,
      evicted,
      capacityKnown,
      maxContacts: capacityKnown ? (maxContacts as number) : null,
      freeSlotsBefore,
      freeSlotsAfter: capacityKnown ? Math.max(0, (maxContacts as number) - deviceCount) : null,
      ...(error ? { error } : {}),
    };
  }

  /**
   * Remove a contact from the device's contact list. On success, the
   * in-memory contact map and meshcore_nodes row are cleared. Companion only.
   * With `keepNode` (#5777) only the radio's table changes: the node row and
   * the in-memory contact stay, marked `onDevice: false`.
   */
  async removeContact(publicKey: string, opts: { keepNode?: boolean } = {}): Promise<boolean> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Remove-contact requires Companion firmware');
      return false;
    }
    if (!this.connected) return false;
    try {
      const response = await this.sendBridgeCommand('remove_contact', { public_key: publicKey });
      if (!response.success) {
        logger.warn(`[MeshCore] remove_contact failed for ${publicKey}: ${response.error}`);
        return false;
      }
      if (opts.keepNode) {
        // #5777: radio table only. MeshMonitor keeps the node row and history,
        // so no tombstone (nothing to resurrect) and no removed-contact event.
        await this.markContactOnDevice(publicKey, false);
        return true;
      }
      this.contacts.delete(publicKey);
      // Tombstone before the DB delete so an advert-triggered refresh that races
      // in can't re-persist the row we're removing (#3878).
      this.tombstoneContact(publicKey);
      try {
        await databaseService.meshcore.deleteNode(publicKey, this.sourceId);
      } catch (err) {
        logger.warn(`[MeshCore:${this.sourceId}] deleteNode after remove_contact failed: ${(err as Error).message}`);
      }
      this.emit('contact_removed', { sourceId: this.sourceId, publicKey });
      dataEventEmitter.emitMeshCoreContactUpdated({ publicKey, removed: true } as any, this.sourceId);
      logger.debug(`[MeshCore] Removed contact ${publicKey.substring(0, 16)}…`);
      return true;
    } catch (error) {
      logger.error('[MeshCore] removeContact threw:', error);
      return false;
    }
  }

  /**
   * Last "Clear stored posts & re-sync" per room (#6579), epoch ms, mirrored
   * from `meshcore_nodes.lastRoomClearAt`. The DB is the record; this only
   * saves a read per room post. Loaded lazily, so a restart re-reads it.
   */
  private roomClearAtCache = new Map<string, number | null>();
  /** Rooms with a clear in progress, so a double click cannot run two. */
  private roomClearInFlight = new Set<string>();

  private async getRoomClearAtCached(roomKey: string): Promise<number | null> {
    const key = roomKey.toLowerCase();
    if (this.roomClearAtCache.has(key)) return this.roomClearAtCache.get(key) ?? null;
    let at: number | null;
    try {
      at = await databaseService.meshcore.getRoomClearAt(this.sourceId, key);
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] Could not read lastRoomClearAt: ${(err as Error).message}`);
      return null;
    }
    this.roomClearAtCache.set(key, at);
    return at;
  }

  /**
   * Is this room post an old one coming back after a clear (#6579)? True when
   * the room server's post time is at or before the last clear. A post with
   * no usable time (0) counts as new.
   */
  private async isRoomResyncReplay(roomKey: string, postSec: number): Promise<boolean> {
    if (!postSec || postSec <= 0) return false;
    const clearAt = await this.getRoomClearAtCached(roomKey);
    return clearAt !== null && postSec * 1000 <= clearAt;
  }

  /**
   * "Clear stored posts & re-sync" for one room server (#6579).
   *
   * The "which posts do I still need" cursor is the companion's
   * ContactInfo.sync_since for the room. It goes out in every login and the
   * room server only pushes posts newer than it, so deleting MeshMonitor's
   * rows alone would bring nothing back. The firmware keeps sync_since when
   * CMD_ADD_UPDATE_CONTACT hits an existing contact and sets it to 0 only for
   * a new one, so the room contact is removed and written back with all its
   * fields (`reset_contact_sync`). Then:
   *   - the 30-minute cooldown is stamped in the database (restart-proof);
   *   - this room's received posts are deleted on this source. Our own posts
   *     stay: a room server never pushes a post back to its author;
   *   - the in-memory login flag is dropped. With auto-sync on, the Room Sync
   *     scheduler owes the room one login (lastRoomClearAt newer than the
   *     last login) and makes it on its normal tick, inside its 60s TX floor
   *     and failure back-off. Nothing here transmits.
   * MeshMonitor's node row (name, saved password, favourite, sync settings)
   * is never deleted.
   */
  async clearRoomPostsAndResync(roomPublicKey: string, now: number = Date.now()): Promise<ClearRoomPostsResult> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      return { status: 'unavailable' };
    }
    const key = roomPublicKey.toLowerCase();
    const live = this.contacts.get(key);
    const dbNode = await databaseService.meshcore.getNodeByPublicKeyAndSource(key, this.sourceId);
    const advType = live?.advType ?? dbNode?.advType ?? null;
    if (advType !== MeshCoreDeviceType.ROOM_SERVER) return { status: 'not_room' };
    if (this.roomClearInFlight.has(key)) return { status: 'busy' };
    this.roomClearInFlight.add(key);
    try {
      const lastClear = await databaseService.meshcore.getRoomClearAt(this.sourceId, key);
      if (lastClear !== null && now - lastClear < ROOM_CLEAR_COOLDOWN_MS) {
        return { status: 'cooldown', retryAfterMs: lastClear + ROOM_CLEAR_COOLDOWN_MS - now };
      }

      const response = await this.sendBridgeCommand('reset_contact_sync', { public_key: key });
      if (!response.success) {
        if (response.error === MESHCORE_CONTACT_NOT_ON_DEVICE) return { status: 'not_on_device' };
        return { status: 'failed', error: response.error || 'The radio did not reset the room contact' };
      }
      if (response.data?.removed !== true) {
        return { status: 'failed', error: 'The radio did not remove the room contact' };
      }
      if (response.data?.readded !== true) {
        // Removed but not written back: put it back from what MeshMonitor
        // knows (flood path until the next advert) so logins keep working.
        logger.warn(`[MeshCore:${this.sourceId}] Room ${key.substring(0, 12)}… removed but not re-added; restoring from the stored contact`);
        const restored = await this.addContactToDevice(key, { confirmFull: true });
        if (restored.status !== 'added' && restored.status !== 'already_on_device') {
          await this.markContactOnDevice(key, false);
          return {
            status: 'failed',
            error: 'The room contact was removed from the radio but could not be added back. Use "Add to radio" on the room.',
            contactMissing: true,
          };
        }
      }

      // The device cursor is reset: start the cooldown before anything else
      // can fail, so a retry cannot reset it again inside the window.
      await databaseService.meshcore.recordRoomClear(this.sourceId, key, now);
      this.roomClearAtCache.set(key, now);

      const deleted = await this.purgeRoomPosts(key);
      // Login state is keyed by the raw key as given at login, so drop both forms.
      this.roomLoggedInNodes.delete(key);
      this.roomLoggedInNodes.delete(roomPublicKey);
      await this.markContactOnDevice(key, true);

      const config = await databaseService.meshcore.getRoomSyncConfig(this.sourceId, key).catch(() => null);
      const resyncQueued = config?.enabled === true;
      logger.info(
        `[MeshCore:${this.sourceId}] Cleared ${deleted} stored post(s) for room ${key.substring(0, 12)}… and reset its sync cursor` +
        (resyncQueued ? ' (Room Sync will log in on its next slot)' : ' (log in to pull the posts again)'),
      );
      return { status: 'done', deleted, resyncQueued, clearedAt: now };
    } catch (error) {
      logger.error(`[MeshCore:${this.sourceId}] clearRoomPostsAndResync threw:`, error);
      return { status: 'failed', error: (error as Error).message };
    } finally {
      this.roomClearInFlight.delete(key);
    }
  }

  /**
   * Delete the room's RECEIVED posts on this source (#6579), plus any
   * reactions pointing at them, and tell clients. Our own posts stay: the
   * room server never sends a post back to its author, so a deleted one
   * could not come back.
   */
  private async purgeRoomPosts(roomKey: string): Promise<number> {
    const rows = await databaseService.meshcore.getMessageEndpointsForSource(this.sourceId, 'room_post');
    const selfKey = this.localNode?.publicKey;
    const ids = rows
      .filter(r => r.messageType === 'room_post'
        && MeshCoreManager.keysMatch(r.toPublicKey, roomKey)
        && r.fromPublicKey !== 'local'
        && !MeshCoreManager.keysMatch(r.fromPublicKey, selfKey))
      .map(r => r.id);
    if (ids.length === 0) return 0;
    const count = await databaseService.meshcore.deleteMessagesByIds(ids, this.sourceId);
    const gone = await this.deleteReactionsOf(ids);
    const deleted = new Set([...ids, ...gone]);
    this.messages = this.messages.filter(m => !deleted.has(m.id));
    invalidatePendingReactions(this.sourceId);
    dataEventEmitter.emitMeshCoreMessagesDeleted({ ids: [...deleted] }, this.sourceId);
    return count;
  }

  /**
   * Rename a contact in the device's saved contact table, keeping its type,
   * flags, route and advert fields as the device holds them. On success the
   * in-memory contact + meshcore_nodes row take the new name. Companion only;
   * a local serial write (no RF), so receive-only mode does not block it.
   * Used by the Virtual Node's AddUpdateContact relay (#5350).
   */
  async setContactName(publicKey: string, name: string): Promise<boolean> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Set-contact-name requires Companion firmware');
      return false;
    }
    if (!this.connected) return false;
    // Firmware ContactInfo.name is char[32] incl. the NUL terminator.
    if (Buffer.byteLength(name, 'utf8') > 31) {
      logger.warn(`[MeshCore:${this.sourceId}] setContactName: name longer than 31 UTF-8 bytes`);
      return false;
    }
    try {
      const response = await this.sendBridgeCommand('set_contact_name', { public_key: publicKey, name });
      if (!response.success) {
        logger.warn(`[MeshCore] set_contact_name failed for ${publicKey.substring(0, 16)}…: ${response.error}`);
        return false;
      }
      const existing = this.contacts.get(publicKey);
      if (existing) {
        const updated: MeshCoreContact = { ...existing, advName: name, name };
        this.contacts.set(publicKey, updated);
        void this.persistContact(updated);
        this.emit('contacts_updated', { sourceId: this.sourceId, contact: updated });
        dataEventEmitter.emitMeshCoreContactUpdated(updated, this.sourceId);
      }
      logger.debug(`[MeshCore:${this.sourceId}] Renamed contact ${publicKey.substring(0, 16)}…`);
      return true;
    } catch (error) {
      logger.error('[MeshCore] setContactName threw:', error);
      return false;
    }
  }

  /** Tombstone a removed contact so `get_contacts` re-sync won't resurrect it (#3878). */
  private tombstoneContact(publicKey: string): void {
    if (!publicKey) return;
    this.removedContacts.set(publicKey.toLowerCase(), Date.now() + MeshCoreManager.TOMBSTONE_TTL_MS);
  }

  /** True while `publicKey` is under an unexpired removal tombstone. Prunes on read. */
  private isContactTombstoned(publicKey: string): boolean {
    const key = publicKey.toLowerCase();
    const expiry = this.removedContacts.get(key);
    if (expiry === undefined) return false;
    if (Date.now() >= expiry) {
      this.removedContacts.delete(key);
      return false;
    }
    return true;
  }

  /**
   * Clear a removal tombstone — the contact is genuinely back (a live advert
   * from that key, or an explicit user re-add), so it should sync normally.
   */
  private clearContactTombstone(publicKey: string): void {
    if (this.removedContacts.delete(publicKey.toLowerCase())) {
      logger.debug(`[MeshCore:${this.sourceId}] Cleared removal tombstone for ${publicKey.substring(0, 16)}…`);
    }
  }

  /**
   * Forget a contact locally: delete its meshcore_nodes row and in-memory entry
   * and fire a contact-updated push — WITHOUT the device round-trip that
   * {@link removeContact} requires. This is the cleanup fallback for malformed
   * or "ghost" rows (e.g. a room server that landed in the DB twice, once with a
   * truncated public key) that the device's `remove_contact` can't match, so the
   * stale entry can still be removed from MeshMonitor. Works while disconnected
   * and regardless of device type.
   */
  async forgetLocalContact(publicKey: string): Promise<boolean> {
    const hadInMemory = this.contacts.delete(publicKey);
    // Tombstone regardless of the DB outcome: the contact still lives on the
    // companion's saved-contact list, so without this the next advert-triggered
    // or reconnect `get_contacts` re-sync re-inserts the row and the "Remove"
    // appears to do nothing (#3878).
    this.tombstoneContact(publicKey);
    let deletedRow: boolean;
    try {
      deletedRow = await databaseService.meshcore.deleteNode(publicKey, this.sourceId);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] forgetLocalContact deleteNode failed: ${(err as Error).message}`);
      return false;
    }
    // Success when we removed a stored row or an in-memory entry. A key that
    // matched neither is a genuine no-op — don't fire the removed-contact event
    // in that case, or the UI would flicker (node briefly vanishes on the
    // WebSocket push, then reappears once the next poll finds it unchanged).
    const removed = deletedRow || hadInMemory;
    if (removed) {
      this.emit('contact_removed', { sourceId: this.sourceId, publicKey });
      dataEventEmitter.emitMeshCoreContactUpdated({ publicKey, removed: true } as any, this.sourceId);
    }
    logger.debug(`[MeshCore:${this.sourceId}] Forgot local contact ${publicKey.substring(0, 16)}… (row=${deletedRow}, mem=${hadInMemory})`);
    return removed;
  }

  /**
   * Export a contact as a signed advert blob (for QR/URL/NFC sharing).
   * Pass null publicKey to export the local node's own identity.
   * Returns the raw advert bytes as a number array, or null on failure.
   */
  async exportContact(publicKey: string | null): Promise<number[] | null> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Export-contact requires Companion firmware');
      return null;
    }
    if (!this.connected) return null;
    try {
      const params: Record<string, unknown> = {};
      if (publicKey) params.public_key = publicKey;
      const response = await this.sendBridgeCommand('export_contact', params);
      if (!response.success) {
        logger.warn(`[MeshCore] export_contact failed: ${response.error}`);
        return null;
      }
      const bytes = response.data?.advert_bytes;
      if (!Array.isArray(bytes)) return null;
      logger.debug(`[MeshCore] Exported contact ${publicKey ? publicKey.substring(0, 16) + '…' : '(self)'} (${bytes.length}B)`);
      return bytes;
    } catch (error) {
      logger.error('[MeshCore] exportContact threw:', error);
      return null;
    }
  }

  /**
   * Import a contact from a signed advert blob. On success, refreshes
   * the contact list so the new contact appears in the UI.
   */
  async importContact(advertBytes: number[]): Promise<boolean> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Import-contact requires Companion firmware');
      return false;
    }
    if (!this.connected) return false;
    try {
      const response = await this.sendBridgeCommand('import_contact', { advert_bytes: advertBytes });
      if (!response.success) {
        logger.warn(`[MeshCore] import_contact failed: ${response.error}`);
        return false;
      }
      await this.refreshContacts();
      logger.debug(`[MeshCore] Imported contact (${advertBytes.length}B advert)`);
      return true;
    } catch (error) {
      logger.error('[MeshCore] importContact threw:', error);
      return false;
    }
  }

  /**
   * Sync the device's RTC to the server's clock. Companion only.
   *
   * Returns a discriminated result so the caller can tell the guard cases
   * (wrong device type / disconnected) apart from an actual command failure,
   * and surface the real reason. Previously this returned a bare boolean and
   * the route reported every failure as "disconnected or not a Companion
   * device" even when the device had rejected the command (issue #3570).
   */
  async syncDeviceTime(): Promise<SyncDeviceTimeResult> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      // P9 #6255: Repeater `time <epoch>`; the firmware only moves the clock forward.
      if (!this.connected) return { ok: false, reason: 'disconnected' };
      try {
        const reply = parseCliReply(await this.sendRepeaterCommand(`time ${Math.floor(Date.now() / 1000)}`));
        if (reply.kind === 'ok') return { ok: true };
        if (/clock cannot go backwards/i.test(reply.text)) {
          return {
            ok: false,
            reason: 'clock-ahead',
            error: 'The repeater clock is ahead of the server clock and the firmware cannot move it backwards.',
          };
        }
        return { ok: false, reason: 'command-failed', error: reply.text || 'No reply from the repeater' };
      } catch (error) {
        return { ok: false, reason: 'command-failed', error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Sync-device-time requires Companion firmware');
      return { ok: false, reason: 'not-companion' };
    }
    if (!this.connected) return { ok: false, reason: 'disconnected' };
    try {
      const response = await this.sendBridgeCommand('set_device_time', {});
      if (!response.success) {
        // meshcore.js rejects with NO argument on a firmware Err, which can
        // surface as the literal string "undefined" (issue #3570). Manufacture
        // an actionable reason rather than logging/returning "undefined".
        const raw = response.error ?? '';
        const friendly = /timeout/i.test(raw)
          ? 'Device did not respond to the time-sync command — the firmware may not support setting the RTC over this transport.'
          : raw && raw !== 'undefined'
            ? raw
            : 'Device rejected the time-sync command — the firmware may not support setting the RTC over this transport.';
        logger.warn(`[MeshCore:${this.sourceId}] set_device_time failed: ${friendly}`);
        return { ok: false, reason: 'command-failed', error: friendly };
      }
      logger.debug(`[MeshCore:${this.sourceId}] Device time synced to server clock`);
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('[MeshCore] syncDeviceTime threw:', error);
      return { ok: false, reason: 'command-failed', error: message };
    }
  }

  /**
   * Push the server clock to the local Companion RTC now, then keep it fresh on
   * a slow interval for the life of the connection (issue #3954). Companion-only
   * and best-effort: a device that rejects `set_device_time` (or isn't a
   * Companion) is simply left alone. Safe to call repeatedly — it re-arms the
   * single timer rather than stacking them.
   */
  private startDeviceTimeSync(): void {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return;
    this.stopDeviceTimeSync();

    const syncOnce = () => {
      void this.syncDeviceTime().then((result) => {
        if (!result.ok && result.reason === 'command-failed') {
          logger.debug(`[MeshCore:${this.sourceId}] Periodic device-time sync failed: ${result.error}`);
        }
      });
    };

    syncOnce();
    this.deviceTimeSyncTimer = setInterval(syncOnce, MeshCoreManager.DEVICE_TIME_SYNC_INTERVAL_MS);
  }

  private stopDeviceTimeSync(): void {
    if (this.deviceTimeSyncTimer !== null) {
      clearInterval(this.deviceTimeSyncTimer);
      this.deviceTimeSyncTimer = null;
    }
  }

  /**
   * Query the neighbour list from a remote repeater node. Returns an array
   * of neighbour entries with pubkey prefix, last-heard age, and SNR.
   * Requires firmware v1.9.0+ on the target repeater.
   */
  async getNeighbours(publicKey: string, opts?: {
    count?: number;
    offset?: number;
    orderBy?: number;
    skipLogin?: boolean;
    /** #6748: automatic jobs gate every packet (login attempts, the request, a stale-session retry). */
    floodGate?: AutoFloodGate;
    /** #6748: the caller already claimed the first request's slot. */
    firstAskClaimed?: boolean;
  }): Promise<{
    total: number;
    neighbours: { publicKeyPrefix: string; heardSecondsAgo: number; snr: number }[];
  } | null> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    if (!this.connected) return null;
    // Establish a session with the saved password first — repeaters gate the
    // neighbours query behind a guest/admin login, and this binary path (like
    // the CLI `neighbors` path) otherwise fails with no session. Never
    // anonymous-logs-in (see ensureSavedLogin). A paged fetch (#5413) logs
    // in before page 1 only: the repeater keeps the session in its ACL, so
    // later pages pass `skipLogin`.
    this.requireTransmit();
    const gate = opts?.floodGate;
    const login = opts?.skipLogin ? 'skipped' : await this.ensureSavedLoginDetailed(publicKey, { floodGate: gate });
    if (gate && !opts?.firstAskClaimed && !(await gate())) {
      logger.debug(`[MeshCore:${this.sourceId}] get_neighbours ${publicKey.substring(0, 16)}… skipped: daily flood budget spent`);
      return null;
    }
    const ask = () => this.sendBridgeCommand('get_neighbours', {
      public_key: publicKey,
      count: opts?.count ?? 10,
      offset: opts?.offset ?? 0,
      order_by: opts?.orderBy ?? 0,
    }, 30000);
    try {
      let response = await ask();
      // No reply on a resumed session (#5785): it may be stale. One fresh
      // login, one retry. A contact missing from the radio sent nothing, so
      // a login cannot help there.
      if (
        !response.success &&
        login === 'resumed' &&
        response.error !== MESHCORE_CONTACT_NOT_ON_DEVICE &&
        (await this.retryAfterStaleSession(publicKey, gate)) &&
        (!gate || (await gate()))
      ) {
        response = await ask();
      }
      if (!response.success) {
        logger.warn(`[MeshCore] get_neighbours failed for ${publicKey}: ${response.error}`);
        return null;
      }
      const d = response.data ?? {};
      return {
        total: d.total ?? 0,
        neighbours: (d.neighbours ?? []).map((n: any) => ({
          publicKeyPrefix: n.public_key_prefix,
          heardSecondsAgo: n.heard_seconds_ago,
          snr: n.snr,
        })),
      };
    } catch (error) {
      logger.error('[MeshCore] getNeighbours threw:', error);
      return null;
    }
  }

  /** Attach contact names and full keys to raw neighbour entries. */
  resolveNeighbours(neighbours: RawNeighbour[]): ResolvedNeighbour[] {
    return neighbours.map((n) => {
      const contact = this.resolveContactByPrefix(n.publicKeyPrefix);
      return {
        ...n,
        name: contact?.advName ?? contact?.name ?? null,
        fullPublicKey: contact?.publicKey ?? null,
      };
    });
  }

  /**
   * Persist a neighbour fetch for one reporter (#5413).
   *
   * `complete` means we read the whole table: replace the stored set (it may
   * rightly shrink, or empty). Anything less (the autopoll's one page, the
   * page cap, a cancel, a failure part-way) merges instead, so a partial read
   * never wipes a fuller stored set: fresh rows win, other stored rows stay,
   * trimmed to the table size the repeater reported. An empty partial read
   * changes nothing.
   */
  async storeNeighbours(
    publicKey: string,
    neighbours: RawNeighbour[],
    total: number | null,
    complete: boolean,
  ): Promise<{ written: number; stored: NeighboursStoreAction }> {
    const fresh = this.resolveNeighbours(neighbours)
      .filter((n) => n.fullPublicKey !== null)
      .map((n) => ({ neighborPublicKey: n.fullPublicKey!, snr: n.snr, lastHeardSecs: n.heardSecondsAgo }));

    // #6274: the watch sees only rows THIS read returned, never the carried
    // ones mergeNeighbourRows adds back (their ages are extrapolated).
    const watchRows: FreshNeighbour[] = fresh
      .filter((n) => n.neighborPublicKey.toLowerCase() !== publicKey.toLowerCase())
      .map((n) => ({ neighborKey: n.neighborPublicKey.toLowerCase(), heardSecondsAgo: n.lastHeardSecs, snr: n.snr }));

    await this.recordNeighbourSnr(publicKey, fresh);

    if (complete) {
      await databaseService.meshcore.insertNeighborsBatch(this.sourceId, publicKey, fresh);
      await this.watchNeighbours(publicKey, watchRows, true);
      return { written: fresh.length, stored: 'replaced' };
    }
    if (neighbours.length === 0) return { written: 0, stored: 'none' };

    const stored = await databaseService.meshcore.getNeighborsForReporter(this.sourceId, publicKey);
    const rows = mergeNeighbourRows(fresh, stored, total, neighbours.length, Date.now());
    await databaseService.meshcore.insertNeighborsBatch(this.sourceId, publicKey, rows);
    await this.watchNeighbours(publicKey, watchRows, false);
    return { written: fresh.length, stored: 'merged' };
  }

  /** When this source last dropped expired neighbour SNR history (#6948). */
  private lastNeighbourSnrPrune = 0;

  /**
   * Keep one read's neighbour SNRs as history (#6948): only the rows the read
   * returned, never the carried ones. DB writes only, no airtime. Never
   * throws: a failed history write must not lose the neighbour set.
   */
  private async recordNeighbourSnr(publicKey: string, readings: readonly NeighborSnrReading[]): Promise<void> {
    const now = Date.now();
    try {
      await databaseService.meshcoreNeighborSnr.insertReadings(this.sourceId, publicKey, readings, now);
      if (now - this.lastNeighbourSnrPrune < NEIGHBOUR_SNR_PRUNE_EVERY_MS) return;
      await databaseService.meshcoreNeighborSnr.deleteOlderThan(this.sourceId, now - NEIGHBOR_SNR_RETENTION_HOURS * 3_600_000);
      // Only after it worked, so a failed prune runs again on the next read.
      this.lastNeighbourSnrPrune = now;
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] failed to store neighbour SNR history: ${(err as Error).message}`);
    }
  }

  /**
   * Feed one poll's returned neighbour rows to the confirmed-new-neighbour
   * watch (#6274). DB writes and one in-process event only: no airtime. Never
   * throws, so it cannot break neighbour storage. `complete` is true only for a
   * read of the whole, untruncated table (absence is then evidence).
   */
  private async watchNeighbours(reporterKey: string, rows: FreshNeighbour[], complete: boolean): Promise<void> {
    await observeNeighbours(databaseService.meshcore, this.sourceId, reporterKey, rows, {
      complete,
      pollAtMs: Date.now(),
    });
  }

  /**
   * Read a repeater's neighbour table page by page and store it once (#5413).
   *
   *  - `manual`: up to MANUAL_NEIGHBOURS_MAX_PAGES (the 50-entry table),
   *    newest first. For the Contact Details "Neighbours" button and the
   *    manual "Poll Neighbours" button.
   *  - `automated`: one page, strongest first. For the autopoll scheduler.
   *
   * Every page waits the shared 60 s mesh-TX floor and stamps `lastMeshTxAt`
   * before it sends, except page 1 when the caller already stamped it
   * (`firstSlotReserved`, as the scheduler does). Never throws for a failed
   * page; the summary says how it ended. Storage follows `storeNeighbours`.
   */
  async fetchAndStoreNeighbours(
    publicKey: string,
    opts: {
      mode: 'manual' | 'automated';
      firstSlotReserved?: boolean;
      signal?: AbortSignal;
      onProgress?: (event: NeighboursFetchEvent) => void;
      minIntervalMs?: number;
      /** Manual fetch: page 1 takes its slot through the manual queue (#6493). */
      manualSlot?: { ownerKey: string; requestId?: string; onGranted?: (grantedAt: number) => void | Promise<void> };
      /** #6748: automatic fetches claim a flood slot per flooded packet; paging stops when refused. */
      floodGate?: AutoFloodGate;
    },
  ): Promise<NeighboursFetchSummary> {
    const manual = opts.mode === 'manual';
    const keyShort = publicKey.substring(0, 16);
    const onProgress = opts.onProgress;
    const result = await fetchNeighbourPages(this, publicKey, {
      maxPages: manual ? MANUAL_NEIGHBOURS_MAX_PAGES : AUTOMATED_NEIGHBOURS_MAX_PAGES,
      orderBy: manual ? NEIGHBOURS_ORDER_NEWEST : NEIGHBOURS_ORDER_STRONGEST,
      minIntervalMs: opts.minIntervalMs ?? MESH_TX_FLOOR_MS,
      firstSlotReserved: opts.firstSlotReserved,
      floodGate: opts.floodGate,
      manualSlot: opts.manualSlot && {
        ...opts.manualSlot,
        beforeClaim: () => !opts.signal?.aborted && this.isConnected() && !this.isReceiveOnly(),
      },
      signal: opts.signal,
      onProgress: onProgress
        ? (event) => {
          if (event.phase === 'page') {
            onProgress({ ...event, neighbours: this.resolveNeighbours(event.neighbours) });
          } else {
            onProgress(event);
          }
        }
        : undefined,
    });

    if (result.outcome === 'cancelled' || result.outcome === 'failed' || result.outcome === 'superseded') {
      logger.info(
        `[MeshCore:${this.sourceId}] Neighbour fetch for ${keyShort}… ${result.outcome} after ` +
          `${result.pagesFetched} page(s): ${result.neighbours.length} of ${result.total ?? '?'} collected` +
          (result.error ? ` (${result.error})` : ''),
      );
    }

    let written = 0;
    let stored: NeighboursStoreAction = 'none';
    try {
      ({ written, stored } = await this.storeNeighbours(
        publicKey,
        result.neighbours,
        result.total,
        result.outcome === 'complete',
      ));
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Failed to store neighbours for ${keyShort}…: ${(err as Error).message}`);
    }

    return {
      outcome: result.outcome,
      total: result.total,
      neighbours: this.resolveNeighbours(result.neighbours),
      pagesFetched: result.pagesFetched,
      written,
      stored,
      ...(result.error ? { error: result.error } : {}),
    };
  }

  /**
   * One automated neighbours poll: a single page, strongest first, merged
   * into the stored set (#4618, #5413). Used by the MeshCoreNeighboursScheduler
   * and the legacy single-shot poll route.
   *
   * Returns `{ total, written }`, or `null` when the query failed
   * (disconnected, not a Companion, firmware too old, or the bridge returned
   * an error). Does NOT own the per-source 60s TX gate or the
   * `lastNeighborsRequestAt` stamp: callers stamp before calling, mirroring
   * the telemetry scheduler's division of labour.
   */
  async pollNeighborsAndStore(publicKey: string, opts: { floodGate?: AutoFloodGate } = {}): Promise<{ total: number; written: number } | null> {
    const summary = await this.fetchAndStoreNeighbours(publicKey, { mode: 'automated', firstSlotReserved: true, floodGate: opts.floodGate });
    if (summary.outcome === 'failed' && summary.pagesFetched === 0) return null;
    return { total: summary.total ?? 0, written: summary.written };
  }

  /**
   * Push the server's wall clock to a remote repeater's RTC (#4916).
   *
   * Shared by the MeshCoreTimeSyncScheduler and the manual per-node
   * time-sync route so both paths behave identically. Mirrors
   * `pollNeighborsAndStore`'s division of labour: this does NOT own the
   * per-source 60s TX gate or the `lastTimeSyncAt` stamp — callers enforce
   * those.
   *
   * Up to two round-trips on the air, which is why the scheduler's default
   * cadence is 12h rather than the 15 min Meshtastic uses:
   *   1. `ensureSavedLoginDetailed()` — `time` is a mutating verb, so a guest
   *      session is not enough. It resumes a remembered session (#5785) with
   *      no packets; otherwise it logs in (2 packets).
   *   2. `sendCliCommand(publicKey, 'clock sync')` — rewritten at the
   *      chokepoint by `rewriteClockSync()` into the absolute
   *      `time <epoch>` verb (#3954). We pass the `clock sync` spelling
   *      rather than building `time <epoch>` here so the epoch is stamped as
   *      late as possible, after the login round-trip has already elapsed.
   *
   * So a sync costs 2 packets on a live session, 4 without one, and at worst
   * 1 + 4 when a resumed session turns out stale: the unanswered command,
   * then one fresh login and one retry (`retryAfterStaleSession`).
   *
   * Returns a discriminated result rather than a bare boolean because the
   * failure modes need to be told apart in the UI:
   *   - `no-credential` — no admin login: nothing saved (or it was rotated)
   *     and no confirmed password-free login (#6939), or the login failed.
   *   - `rejected` — firmware refused. Almost always its `secs > curr`
   *     guard: MeshCore will not let a clock move BACKWARDS, so a repeater
   *     whose RTC runs ahead of the server rejects every push until it is
   *     manually corrected or reboots.
   *   - `failed` — no reply (timeout / offline / lossy path). Worth retrying
   *     on the next cadence.
   */
  async syncNodeTime(
    publicKey: string,
  ): Promise<
    | { status: 'ok'; reply: string; elapsedMs: number }
    | { status: 'rejected'; reply: string }
    | { status: 'no-credential' }
    | { status: 'failed'; error: string }
  > {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      return { status: 'failed', error: 'Remote time sync requires Companion firmware' };
    }
    if (!this.connected) {
      return { status: 'failed', error: 'MeshCore source not connected' };
    }

    const login = await this.ensureSavedLoginDetailed(publicKey);
    if (login === 'failed') {
      return { status: 'no-credential' };
    }

    const push = async (): Promise<
      | { status: 'ok'; reply: string; elapsedMs: number }
      | { status: 'rejected'; reply: string }
      | { status: 'failed'; error: string; timedOut: boolean }
    > => {
      try {
        // 'clock sync' is rewritten to `time <epoch>` inside sendCliCommand.
        const { reply, elapsedMs } = await this.sendCliCommand(publicKey, 'clock sync');
        // Firmware answers an accepted `time` with an OK/ack line and a refused
        // one with an "ERR: ..." line — most commonly "clock cannot go
        // backwards" when the target's RTC is ahead of ours.
        if (/^\s*err\b/i.test(reply) || /cannot go backwards/i.test(reply)) {
          return { status: 'rejected', reply: reply.trim() };
        }
        return { status: 'ok', reply: reply.trim(), elapsedMs };
      } catch (error) {
        const message = (error as Error).message;
        return { status: 'failed', error: message, timedOut: /timed out/i.test(message) };
      }
    };

    let result = await push();
    // A resumed session that gets no reply may be stale (#5785): the remote
    // drops a CLI DM from a sender not in its ACL without a word. Log in
    // fresh once and push once more; never more.
    if (result.status === 'failed' && result.timedOut && login === 'resumed') {
      if (await this.retryAfterStaleSession(publicKey)) {
        result = await push();
      }
    }
    if (result.status === 'failed') return { status: 'failed', error: result.error };
    return result;
  }

  /**
   * Reboot the locally connected device. Companion only. This is a
   * destructive operation — the device will disconnect and restart.
   */
  async rebootDevice(): Promise<boolean> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      if (!this.connected) return false;
      return this.sendRepeaterNoReply('reboot');
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Reboot requires Companion firmware');
      return false;
    }
    if (!this.connected) return false;
    try {
      const response = await this.sendBridgeCommand('reboot', {}, 10000);
      if (!response.success) {
        logger.warn(`[MeshCore] reboot failed: ${response.error}`);
        return false;
      }
      logger.debug(`[MeshCore:${this.sourceId}] Reboot command sent`);
      return true;
    } catch (error) {
      logger.error('[MeshCore] rebootDevice threw:', error);
      return false;
    }
  }

  /**
   * #6195: capture this Companion's OWN Ed25519 identity private key on connect
   * and store it encrypted at rest, so the server can derive the per-peer DM
   * shared secret and decrypt our echoed DMs for exact #6194 heard-by matching.
   *
   * Companion-only, automatic, safe:
   *  - skipped on Repeater / Room Server (no private key to export there);
   *  - at most ONE export attempt per connection (`pkiExportAttempted`);
   *  - skipped entirely when SESSION_SECRET is auto-generated (`canStore`);
   *  - a firmware that lacks ENABLE_PRIVATE_KEY_EXPORT returns null → we persist
   *    a negative marker keyed to the device identity so we don't re-export on
   *    every reconnect;
   *  - if the device reports a DIFFERENT public key than the stored one we set
   *    `keyMismatch` and DO NOT overwrite the captured key.
   *
   * On success (or on finding a matching stored key) the private key is cached
   * in `selfPkiPrivateKeyHex` so the DM hot path stays DB-free.
   */
  private async maybeExportAndStorePkiKey(): Promise<void> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return;
    if (this.pkiExportAttempted) return;
    this.pkiExportAttempted = true;

    const store = getMeshCoreSourcePkiKeyStore();
    if (!store.capability.canStore) {
      logger.debug(
        `[MeshCore:${this.sourceId}] device-key capture disabled: ${store.capability.reason ?? 'SESSION_SECRET auto-generated'}`,
      );
      return;
    }

    const currentPubKey = this.localNode?.publicKey ?? null;
    const UNSUPPORTED_KEY = 'meshcorePkiExportUnsupported';

    // Fast path: a valid stored key for THIS device identity — load it into the
    // hot-path cache and skip the export round-trip.
    if (currentPubKey) {
      const existing = await store.load(this.sourceId);
      if (
        existing.kind === 'ok' &&
        existing.publicKeyHex &&
        existing.publicKeyHex.toLowerCase() === currentPubKey.toLowerCase()
      ) {
        this.selfPkiPrivateKeyHex = existing.privateKeyHex;
        if (existing.keyMismatch) {
          await databaseService.meshcoreSourcePkiKeys.setKeyMismatch(this.sourceId, false);
        }
        return;
      }
    }

    // Negative marker: firmware without the export command returned null before
    // for this identity — don't retry every reconnect. Keyed to the publicKey
    // so a later identity change re-attempts.
    if (currentPubKey) {
      const marked = await databaseService.settings.getSettingForSource(this.sourceId, UNSUPPORTED_KEY);
      if (marked && marked.toLowerCase() === currentPubKey.toLowerCase()) {
        logger.debug(`[MeshCore:${this.sourceId}] device-key export marked unsupported for this identity; skipping`);
        return;
      }
    }

    const hex = await this.exportPrivateKey();
    if (!hex) {
      if (currentPubKey) {
        await databaseService.settings
          .setSourceSetting(this.sourceId, UNSUPPORTED_KEY, currentPubKey)
          .catch(() => undefined);
      }
      logger.debug(`[MeshCore:${this.sourceId}] device-key export returned no key (firmware unsupported?)`);
      return;
    }

    if (!currentPubKey) {
      logger.debug(`[MeshCore:${this.sourceId}] device-key capture: local public key unknown; deferring store`);
      return;
    }

    // Key-mismatch guard: never silently overwrite a captured key with a
    // different device's identity.
    const existingRow = await databaseService.meshcoreSourcePkiKeys.getBySourceId(this.sourceId);
    if (existingRow && existingRow.publicKey && existingRow.publicKey.toLowerCase() !== currentPubKey.toLowerCase()) {
      await databaseService.meshcoreSourcePkiKeys.setKeyMismatch(this.sourceId, true);
      logger.warn(
        `[MeshCore:${this.sourceId}] device public key changed since last capture — refusing to overwrite the stored key (keyMismatch set)`,
      );
      return;
    }

    await store.store(this.sourceId, hex, currentPubKey);
    // A fresh store clears keyMismatch; also clear any stale unsupported marker.
    await databaseService.settings.setSourceSetting(this.sourceId, UNSUPPORTED_KEY, '').catch(() => undefined);
    this.selfPkiPrivateKeyHex = hex;
    logger.info(`[MeshCore:${this.sourceId}] captured device identity key (encrypted at rest) for DM echo matching`);
  }

  /**
   * Export the device's Ed25519 private key for backup. Returns the 64-char
   * hex string, or null on failure. Companion only. SECURITY-SENSITIVE —
   * the caller is responsible for gating access.
   */
  async exportPrivateKey(opts: { reportDisabled?: boolean } = {}): Promise<string | null> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      if (!this.connected) return null;
      this.requireRepeaterGate('keyExport', 'Private key export', '1.8.0');
      try {
        const reply = parseCliReply(await this.sendRepeaterCommand('get prv.key', 5000, { secret: true }));
        const hex = reply.kind === 'value' ? (reply.value ?? '').trim() : '';
        return /^[0-9a-fA-F]{128}$/.test(hex) ? hex.toLowerCase() : null;
      } catch (error) {
        logger.error(`[MeshCore:${this.sourceId}] repeater exportPrivateKey threw: ${(error as Error).message}`);
        return null;
      }
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Export private key requires Companion firmware');
      return null;
    }
    if (!this.connected) return null;
    try {
      const response = await this.sendBridgeCommand('export_private_key', {});
      if (!response.success) {
        logger.warn(`[MeshCore] export_private_key failed: ${response.error}`);
        // meshcore.js rejects with this word on RESP_CODE_DISABLED: the build
        // has no ENABLE_PRIVATE_KEY_EXPORT (#6964).
        if (opts.reportDisabled && response.error === 'disabled') {
          throw new MeshCoreDeviceCommandError('FIRMWARE_UNSUPPORTED', 'This firmware build does not allow private key export');
        }
        return null;
      }
      const hex = response.data?.private_key;
      if (typeof hex !== 'string') return null;
      logger.debug(`[MeshCore:${this.sourceId}] Private key exported`);
      return hex;
    } catch (error) {
      if (isMeshCoreDeviceCommandError(error)) throw error;
      logger.error('[MeshCore] exportPrivateKey threw:', error);
      return null;
    }
  }

  /**
   * Import an Ed25519 private key onto the device. This replaces the
   * device's identity — all existing contacts will need to re-discover
   * it. Companion only. DESTRUCTIVE + SECURITY-SENSITIVE.
   */
  async importPrivateKey(hexKey: string): Promise<boolean> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      if (!this.connected) return false;
      if (!/^[0-9a-fA-F]{128}$/.test(hexKey)) return false;
      this.requireRepeaterGate('keyImport', 'Private key restore', '1.9.0');
      try {
        const reply = parseCliReply(await this.sendRepeaterCommand(`set prv.key ${hexKey}`, 5000, { secret: true }));
        if (reply.kind !== 'ok') {
          logger.warn(`[MeshCore:${this.sourceId}] repeater set prv.key rejected (${reply.kind})`);
          return false;
        }
        // fw 1.12+ reports the new public key; earlier firmware does not, so the
        // announcement then accepts the next new key (the restore is the cause).
        const m = /New pubkey:\s*([0-9a-fA-F]{64})/.exec(reply.text);
        meshcoreOwnIdentityTracker.expectChange(this.sourceId, {
          expectedKey: m?.[1] ?? derivePublicKeyFromPrivateHex(hexKey) ?? undefined,
          reason: 'key_restore',
        });
        await this.sendRepeaterNoReply('reboot');
        return true;
      } catch (error) {
        logger.error(`[MeshCore:${this.sourceId}] repeater importPrivateKey threw: ${(error as Error).message}`);
        return false;
      }
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Import private key requires Companion firmware');
      return false;
    }
    if (!this.connected) return false;
    if (!/^[0-9a-fA-F]{128}$/.test(hexKey)) {
      logger.warn('[MeshCore] importPrivateKey: invalid key format');
      return false;
    }
    try {
      const response = await this.sendBridgeCommand('import_private_key', { private_key: hexKey });
      if (!response.success) {
        logger.warn(`[MeshCore] import_private_key failed: ${response.error}`);
        return false;
      }
      // P9 #6255: tell the identity tracker the new key is the restored one.
      meshcoreOwnIdentityTracker.expectChange(this.sourceId, {
        expectedKey: derivePublicKeyFromPrivateHex(hexKey) ?? undefined,
        reason: 'key_restore',
      });
      logger.debug(`[MeshCore:${this.sourceId}] Private key imported — device identity changed`);
      return true;
    } catch (error) {
      logger.error('[MeshCore] importPrivateKey threw:', error);
      return false;
    }
  }

  /**
   * Login to a remote node for admin access
   */
  async loginToNode(publicKey: string, password: string): Promise<MeshCoreLoginResult | null> {
    return (await this.loginToNodeWithOutcome(publicKey, password)).result;
  }


  /**
   * Is `publicKey` in the companion's saved contact table? (#5349)
   * `null` when that can't be determined (not a connected Companion, or the
   * read failed). Local serial read — no airtime.
   */
  async isContactOnDevice(publicKey: string): Promise<boolean | null> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    try {
      const response = await this.sendBridgeCommand('has_contact', { public_key: publicKey.toLowerCase() });
      if (!response.success || !response.data) return null;
      return response.data.on_device === true;
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] has_contact failed: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * `loginToNode` plus WHY it failed.
   *
   * Kept separate so the boolean/nullable contract every existing caller
   * relies on stays exactly as it was; only callers that must distinguish a
   * refused password from a lost reply (the room-sync scheduler) reach for
   * this. A refusal arrives as the MESHCORE_LOGIN_REJECTED error the native
   * backend raises off the 0x86 LoginFail push.
   */
  private async loginToNodeWithOutcome(
    publicKey: string,
    password: string,
    opts: { signal?: AbortSignal; onWait?: (waitMs: number) => void } = {},
  ): Promise<{ result: MeshCoreLoginResult | null; outcome: MeshCoreLoginRetryOutcome }> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      logger.warn('[MeshCore] Admin login requires Companion firmware');
      return { result: null, outcome: 'no_reply' };
    }

    this.requireTransmit();
    if (opts.signal?.aborted) return { result: null, outcome: 'cancelled' };

    try {
      // A login request floods when the path to the node is unknown, so it
      // carries the default scope (#3667). The backend waits
      // max(estTimeout x 2, 10 s) for the reply (#5400); the bridge timeout
      // sits above its longest possible attempt so the backend's own
      // deadline, which detaches its listeners, always fires first.
      const response = await this.sendWithDefaultScope(() => this.sendBridgeCommand('login', {
        public_key: publicKey,
        password: password,
        signal: opts.signal,
        onWait: opts.onWait,
      }, MESHCORE_LOGIN_BRIDGE_TIMEOUT_MS));

      if (response.success) {
        logger.debug(`[MeshCore] Logged into node ${publicKey.substring(0, 8)}...`);
        // Firmware >= 1.16 reports the remote's admin flag and version level in
        // the LoginSuccess frame (#4094). Surface them for the Virtual Node to
        // relay; on older firmware they are undefined and callers fall back to
        // the legacy guest/no-version behaviour.
        const d = response.data ?? {};
        const result: MeshCoreLoginResult = {
          isAdmin: typeof d.is_admin === 'number' ? d.is_admin !== 0 : undefined,
          firmwareVerLevel: typeof d.firmware_ver_level === 'number' ? d.firmware_ver_level : undefined,
          serverTimestamp: typeof d.server_timestamp === 'number' ? d.server_timestamp : undefined,
          aclPermissions: typeof d.acl_permissions === 'number' ? d.acl_permissions : undefined,
        };
        this.noteLoginRole(publicKey, result);
        return { result, outcome: 'ok' };
      }
      if (response.error === MESHCORE_LOGIN_CANCELLED) {
        logger.debug(`[MeshCore:${this.sourceId}] Login to ${publicKey.substring(0, 8)}… cancelled`);
        return { result: null, outcome: 'cancelled' };
      }
      if (response.error === MESHCORE_CONTACT_NOT_ON_DEVICE) {
        // The companion could not even send the login: it resolves the target
        // from its own contact table and doesn't hold this one (#5349).
        logger.warn(
          `[MeshCore:${this.sourceId}] Login to ${publicKey.substring(0, 12)}… not sent: ` +
          `the node is not in the radio's contact list`,
        );
        return { result: null, outcome: 'not_on_device' };
      }
      const rejected = response.error === MESHCORE_LOGIN_REJECTED;
      if (rejected) {
        logger.debug(`[MeshCore] Node ${publicKey.substring(0, 8)}… refused the password`);
      } else {
        logger.debug(`[MeshCore] Login to ${publicKey.substring(0, 8)}… failed: ${response.error ?? 'no reply'}`);
      }
      return { result: null, outcome: rejected ? 'rejected' : 'no_reply' };
    } catch (error) {
      // Receive-only / TX-disabled is a hard stop, not a lost reply: let it
      // reach the route (403) instead of being retried as silence.
      if (error instanceof TxDisabledError) throw error;
      logger.error('[MeshCore] Login failed:', error);
      return { result: null, outcome: 'no_reply' };
    }
  }

  /**
   * Log in to a remote node, retrying ONLY when nothing came back (#5400).
   *
   * Shared by every interactive and background login (admin console, room
   * server, saved-credential login before read commands, room-sync
   * scheduler) so they all use the same attempt count, pause, and per-attempt
   * reply wait (constants/meshcoreLogin.ts).
   *
   *  - `no_reply`: pause, then try again, up to MESHCORE_LOGIN_MAX_ATTEMPTS.
   *    Silence on LoRa says nothing about the password.
   *  - `rejected`: stop at once. It is the remote's final answer; more
   *    tries only spend airtime and fill the remote's log.
   *  - `not_on_device`: stop at once. Nothing was sent, and nothing will be
   *    until the contact is added to the radio.
   *  - TX disabled (receive-only): throws, as before.
   *  - `opts.signal` aborting: `cancelled`. No further attempts, and a reply
   *    that lands after the abort is ignored (even an `ok` that raced it).
   */
  async loginToNodeWithRetry(
    publicKey: string,
    password: string,
    opts: MeshCoreLoginOptions = {},
  ): Promise<{ result: MeshCoreLoginResult | null; outcome: MeshCoreLoginRetryOutcome; attempts: number }> {
    const { signal, onProgress } = opts;
    const maxAttempts = MESHCORE_LOGIN_MAX_ATTEMPTS;
    const report = (event: MeshCoreLoginProgressEvent) => {
      try {
        onProgress?.(event);
      } catch (err) {
        logger.debug(`[MeshCore:${this.sourceId}] login progress callback threw: ${(err as Error).message}`);
      }
    };
    const short = `${publicKey.substring(0, 8)}…`;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal?.aborted) return { result: null, outcome: 'cancelled', attempts: attempt - 1 };
      // #6748: every login attempt of an automatic job is its own packet.
      if (opts.floodGate && !(await opts.floodGate())) {
        logger.debug(`[MeshCore:${this.sourceId}] Login to ${short} stopped: daily flood budget spent`);
        return { result: null, outcome: 'cancelled', attempts: attempt - 1 };
      }
      report({ phase: 'sending', attempt, maxAttempts });
      const { result, outcome } = await this.loginToNodeWithOutcome(publicKey, password, {
        signal,
        onWait: (waitMs) => report({ phase: 'waiting', attempt, maxAttempts, waitMs }),
      });
      // A success that raced a cancel is still a cancel: the user asked us
      // to stop, so the UI must not flip to "logged in" behind their back.
      if (signal?.aborted) return { result: null, outcome: 'cancelled', attempts: attempt };
      if (outcome === 'ok') await this.recordRoomJoined(publicKey);
      if (outcome !== 'no_reply') return { result, outcome, attempts: attempt };
      // Not a Companion: nothing went on the air, and retrying cannot help.
      if (this.deviceType !== MeshCoreDeviceType.COMPANION) return { result, outcome, attempts: attempt };
      if (attempt < maxAttempts) {
        logger.debug(`[MeshCore:${this.sourceId}] Login attempt ${attempt}/${maxAttempts} got no reply for ${short}, retrying`);
        report({ phase: 'retrying', attempt, maxAttempts, pauseMs: MESHCORE_LOGIN_RETRY_PAUSE_MS });
        if (!(await sleepUnlessAborted(MESHCORE_LOGIN_RETRY_PAUSE_MS, signal))) {
          return { result: null, outcome: 'cancelled', attempts: attempt };
        }
      }
    }
    logger.warn(`[MeshCore:${this.sourceId}] Login to ${short} got no reply after ${maxAttempts} attempts`);
    return { result: null, outcome: 'no_reply', attempts: maxAttempts };
  }

  /**
   * Record "joined" after a successful login to a room server (#6408). Every
   * login path (Rooms UI, remote console, Room Sync) passes through
   * `loginToNodeWithRetry`, so this one hook covers them all. The room's ACL
   * now holds our companion key, so Room Sync may later re-join with a blank
   * password. Stores no secret. Skips contacts known NOT to be rooms; a
   * contact missing from the map is stamped anyway (harmless on a non-room
   * row, since only room rows are ever read). Best-effort: never throws.
   */
  private async recordRoomJoined(publicKey: string): Promise<void> {
    const contact = this.contacts.get(publicKey);
    if (contact && contact.advType !== 3) return;
    try {
      await databaseService.meshcore.recordRoomLoginOk(this.sourceId, publicKey);
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] could not record room join for ${publicKey.substring(0, 8)}…: ${(err as Error).message}`);
    }
  }

  /**
   * Request status from a remote node
   */
  async requestNodeStatus(publicKey: string): Promise<MeshCoreStatus | null> {
    return (await this.requestNodeStatusDetailed(publicKey)).status;
  }

  /**
   * `requestNodeStatus` plus whether it failed because the node is not in the
   * radio's contact list (#5349) — the one failure worth telling the user
   * about specifically, since nothing was transmitted.
   */
  async requestNodeStatusDetailed(
    publicKey: string,
  ): Promise<{ status: MeshCoreStatus | null; notOnDevice: boolean }> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      return { status: null, notOnDevice: false };
    }

    this.requireTransmit();

    try {
      const response = await this.sendBridgeCommand('get_status', {
        public_key: publicKey,
      }, 15000);

      if (!response.success && response.error === MESHCORE_CONTACT_NOT_ON_DEVICE) {
        // Debug, not warn: the remote-telemetry scheduler polls on a timer
        // and would otherwise repeat this every cycle.
        logger.debug(
          `[MeshCore:${this.sourceId}] Status request to ${publicKey.substring(0, 12)}… not sent: ` +
          `the node is not in the radio's contact list`,
        );
        return { status: null, notOnDevice: true };
      }

      if (response.success && response.data) {
        const d = response.data;
        const status: MeshCoreStatus = {
          batteryMv: d.bat_mv,
          uptimeSecs: d.up_secs,
          queueLen: d.queue_len,
          noiseFloor: d.noise_floor,
          lastRssi: d.last_rssi,
          lastSnr: d.last_snr,
          packetsRecv: d.packets_recv,
          packetsSent: d.packets_sent,
          airTimeSecs: d.air_time_secs,
          sentFlood: d.sent_flood,
          sentDirect: d.sent_direct,
          recvFlood: d.recv_flood,
          recvDirect: d.recv_direct,
          errors: d.errors,
          directDups: d.direct_dups,
          floodDups: d.flood_dups,
          rxAirTimeSecs: d.rx_air_time_secs,
          recvErrors: d.recv_errors,
          txPower: d.tx_power,
          radioFreq: d.radio_freq,
          radioBw: d.radio_bw,
          radioSf: d.radio_sf,
          radioCr: d.radio_cr,
        };
        return { status, notOnDevice: false };
      }
      return { status: null, notOnDevice: false };
    } catch (error) {
      logger.error('[MeshCore] Status request failed:', error);
      return { status: null, notOnDevice: false };
    }
  }

  /**
   * In-memory set of remote-node public keys that we've successfully
   * established a guest session with on the currently-open connection.
   * Cleared on disconnect: a fresh TCP/serial reconnect drops any prior
   * MeshCore session, so callers must re-login.
   *
   * Guest login (empty password) is the canonical way to "unlock"
   * `GetTelemetryData` responses on Repeater firmware whose
   * `telemetry_mode_*` is set to `Disabled` for anonymous callers — see
   * https://github.com/Yeraze/meshmonitor/issues/3092.
   */
  private guestLoggedInNodes: Set<string> = new Set();

  /**
   * In-memory map of room server public keys we've successfully logged into.
   * Cleared on disconnect — firmware drops sessions on reconnect.
   */
  private roomLoggedInNodes: Map<string, { loggedIn: boolean; loginTime: number }> = new Map();

  /**
   * Ensure a guest (empty-password) login session exists for `publicKey`.
   * Returns true if already logged in, or if a fresh login attempt
   * succeeded. Safe to call before every binary request to a repeater:
   * the in-memory set short-circuits repeats on the same connection.
   */
  /** True when a guest session is already open, so `ensureGuestLogin` sends nothing (#6748). */
  hasGuestSession(publicKey: string): boolean {
    return this.guestLoggedInNodes.has(publicKey);
  }

  async ensureGuestLogin(publicKey: string): Promise<boolean> {
    if (this.guestLoggedInNodes.has(publicKey)) return true;
    this.requireTransmit();
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return false;
    if (!this.connected) return false;
    const ok = (await this.loginToNode(publicKey, '')) !== null;
    if (ok) {
      this.guestLoggedInNodes.add(publicKey);
    }
    return ok;
  }

  /**
   * Establish a login session for a remote repeater before a read command,
   * using ONLY the SAVED password for this (source, node). Repeaters gate
   * `neighbors`/`stats` behind a guest (or admin) password; the saved
   * credential is that password.
   *
   * With no usable saved password it logs in with a blank one ONLY for a node
   * the user already logged in to that way and that granted admin (#6939, see
   * `aclLogin`). Otherwise it does NOT fall back to an empty-password
   * ("anonymous") login:
   * on firmware that requires the guest password, an empty login silently
   * downgrades to anonymous — the command then returns nothing and the only
   * symptom is a CLI timeout. So if no password is saved, or every attempt is
   * dropped, this returns false and the caller proceeds without masquerading
   * as anonymous.
   *
   * Retries a few times (like `loginToRoom`) because the login round-trip is
   * easily dropped on a lossy LoRa link to a distant repeater — a single miss
   * must not be treated as "no session".
   *
   * The decrypted plaintext is used in-process only; it never leaves the
   * server (same invariant as the login-with-saved route).
   *
   * Resumes a remembered session (#5785): when `meshcore_admin_sessions`
   * holds a row for this node whose `selfPublicKey` is the connected
   * companion's key, this returns true with NO login exchange. A caller that
   * then gets no reply must use `ensureSavedLoginDetailed` to learn it
   * resumed, clear the row, log in fresh once and retry once (see
   * `retryAfterStaleSession`).
   */
  async ensureSavedLogin(publicKey: string): Promise<boolean> {
    return (await this.ensureSavedLoginDetailed(publicKey)) !== 'failed';
  }

  /**
   * `ensureSavedLogin` that says HOW it succeeded:
   *  - `resumed`   — a remembered session was honoured; nothing was sent.
   *  - `logged_in` — a fresh login succeeded (and was recorded): the saved
   *                  password, or a blank one for a confirmed ACL admin (#6939).
   *  - `failed`    — no session, and no usable login or no reply.
   *
   * `opts.fresh` skips the remembered session and always logs in.
   */
  async ensureSavedLoginDetailed(
    publicKey: string,
    opts: { fresh?: boolean; floodGate?: AutoFloodGate } = {},
  ): Promise<'resumed' | 'logged_in' | 'failed'> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return 'failed';
    if (!this.connected) return 'failed';
    this.requireTransmit();

    if (!opts.fresh && (await this.getAdminSession(publicKey)).active) {
      logger.debug(`[MeshCore:${this.sourceId}] Resuming admin session with ${publicKey.substring(0, 8)}… (no login sent)`);
      return 'resumed';
    }

    let cred;
    try {
      const { getMeshCoreCredentialStore } = await import('./services/meshcoreCredentialStore.js');
      cred = await getMeshCoreCredentialStore().load(this.sourceId, publicKey);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] credential lookup failed for ${publicKey.substring(0, 8)}…: ${(err as Error).message}`);
      return 'failed';
    }
    // No saved password (or unreadable/rotated): a blank login, but only where
    // the user confirmed that it gives admin. Never an anonymous one.
    if (cred.kind !== 'ok') return this.aclLogin(publicKey, opts.floodGate);

    const { result, outcome, attempts } = await this.loginToNodeWithRetry(publicKey, cred.password, { floodGate: opts.floodGate });
    if (outcome === 'ok') {
      await this.recordAdminSession(publicKey, result);
      return 'logged_in';
    }
    if (outcome === 'rejected') await this.clearAdminSession(publicKey);
    logger.warn(`[MeshCore:${this.sourceId}] saved-credential login ${outcome} after ${attempts} attempt(s) for ${publicKey.substring(0, 8)}…`);
    return 'failed';
  }

  // ============ Password-free (ACL) admin login (#6939) ============
  //
  // A node lets a client already in its ACL log in with a blank password and
  // keep its permission. When the user does that and the node grants admin, the
  // node row remembers our companion's key (`aclLoginSelfKey`, no secret), and
  // the scheduled jobs may log in the same way. Nodes the user never confirmed
  // are never tried: a blank login there would only be a guess on the air.

  /**
   * Nodes whose last login was a blank one that did not report a role (firmware
   * before 1.16). A node answers CLI text only for an admin, so the first CLI
   * reply confirms it. In memory: a restart just asks for the login again.
   */
  private unconfirmedAclLogins = new Set<string>();

  /** True when a blank login as the CONNECTED companion was confirmed as admin. */
  async hasAclLogin(publicKey: string): Promise<boolean> {
    const self = this.getSelfPublicKey();
    if (!self) return false;
    try {
      return (await databaseService.meshcore.getAclLoginSelfKey(this.sourceId, publicKey)) === self;
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] ACL login lookup failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** Remember or forget a confirmed ACL admin login. Best-effort; sends nothing. */
  private async setAclLogin(publicKey: string, confirmed: boolean): Promise<void> {
    const self = confirmed ? this.getSelfPublicKey() : null;
    if (confirmed && !self) return;
    try {
      await databaseService.meshcore.setAclLoginSelfKey(this.sourceId, publicKey, self);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] failed to store ACL login state: ${(err as Error).message}`);
    }
  }

  /** What a blank login the USER made says about our ACL entry on that node. */
  private async noteBlankLogin(publicKey: string, result: MeshCoreLoginResult | null): Promise<void> {
    const key = publicKey.toLowerCase();
    const role = meshcoreLoginRole(result);
    this.unconfirmedAclLogins.delete(key);
    if (role === 'admin' || (role === null && result?.isAdmin === true)) await this.setAclLogin(publicKey, true);
    else if (role !== null) await this.setAclLogin(publicKey, false);
    else this.unconfirmedAclLogins.add(key);
  }

  /** Blank-password login for a node with a confirmed ACL admin entry. */
  private async aclLogin(publicKey: string, floodGate?: AutoFloodGate): Promise<'logged_in' | 'failed'> {
    if (!(await this.hasAclLogin(publicKey))) return 'failed';
    const { result, outcome } = await this.loginToNodeWithRetry(publicKey, '', { floodGate });
    const role = meshcoreLoginRole(result);
    if (outcome === 'ok' && (role === null || role === 'admin')) {
      await this.recordAdminSession(publicKey, result, { confirmedAdmin: true });
      return 'logged_in';
    }
    if (outcome === 'ok' || outcome === 'rejected') {
      // The node answered and we are no longer an admin there: stop trying.
      await this.setAclLogin(publicKey, false);
      await this.clearAdminSession(publicKey);
      logger.warn(
        `[MeshCore:${this.sourceId}] ${publicKey.substring(0, 8)}… no longer grants admin without a password ` +
          `(${role ?? outcome}); forgetting that login`,
      );
    }
    // No reply was already logged by loginToNodeWithRetry.
    return 'failed';
  }

  // ============ Remembered admin sessions (#5785) ============
  //
  // A repeater keeps a logged-in client in its ACL (helpers/ClientACL.cpp)
  // with no idle timeout; admin entries are even written to flash and survive
  // a reboot. So a login is usually still valid long after it happened, and
  // repeating it is pure airtime. These rows remember "this source's companion
  // logged in to that node" in the DATABASE, so a MeshMonitor restart keeps
  // them. They never expire on a timer and are NOT cleared on disconnect: the
  // ACL lives on the remote and our identity does not change.
  //
  // A row only counts while the connected companion still has the key it was
  // recorded with. A different radio on the source is a different ACL entry.

  /**
   * The role each node granted on our last successful login to it (#6682),
   * from the LoginSuccess ACL byte. In memory: a restart forgets it, and then
   * nothing is refused on our side (the node still drops non-admin CLI). Keyed
   * by the lower-cased 64-hex key; one entry per node logged in to.
   */
  private loginRoles = new Map<string, MeshCoreLoginRole>();

  private noteLoginRole(publicKey: string, result: MeshCoreLoginResult): void {
    const key = publicKey.toLowerCase();
    const role = meshcoreLoginRole(result);
    if (role) this.loginRoles.set(key, role);
    else this.loginRoles.delete(key);
  }

  /** The role `publicKey` granted on our last login to it, or null when unknown. */
  getLoginRole(publicKey: string): MeshCoreLoginRole | null {
    return this.loginRoles.get(publicKey.toLowerCase()) ?? null;
  }

  /** Forget the granted role (Log out). Sends nothing. */
  forgetLoginRole(publicKey: string): void {
    this.loginRoles.delete(publicKey.toLowerCase());
  }

  /** Our companion's own 64-hex key, lower-cased, or null when unknown. */
  private getSelfPublicKey(): string | null {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) return null;
    const key = this.localNode?.publicKey?.toLowerCase() ?? '';
    return /^[0-9a-f]{64}$/.test(key) ? key : null;
  }

  /**
   * Is there a session we can resume with `publicKey`? DB only, no radio
   * traffic. `reason` says why not:
   *  - `none`          — nothing remembered.
   *  - `other_radio`   — remembered for a different companion key.
   *  - `not_connected` — the companion's key is unknown (not connected).
   */
  async getAdminSession(publicKey: string): Promise<{
    active: boolean;
    loggedInAt: number | null;
    isAdmin: boolean | null;
    reason?: 'none' | 'other_radio' | 'not_connected';
  }> {
    let row;
    try {
      row = await databaseService.meshcoreAdminSessions.get(this.sourceId, publicKey);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] admin session lookup failed: ${(err as Error).message}`);
      return { active: false, loggedInAt: null, isAdmin: null, reason: 'none' };
    }
    if (!row) return { active: false, loggedInAt: null, isAdmin: null, reason: 'none' };
    const self = this.getSelfPublicKey();
    if (!self) return { active: false, loggedInAt: row.loggedInAt, isAdmin: row.isAdmin, reason: 'not_connected' };
    if (row.selfPublicKey !== self) {
      return { active: false, loggedInAt: row.loggedInAt, isAdmin: row.isAdmin, reason: 'other_radio' };
    }
    return { active: true, loggedInAt: row.loggedInAt, isAdmin: row.isAdmin };
  }

  /**
   * Remember a successful login to `publicKey`. Best-effort: a DB failure is
   * logged, never thrown, since the login itself already worked.
   *
   * Admin logins only: the repeater ignores CLI text from a guest, so a
   * resumed guest session would only ever time out. A guest login (the reply
   * says not admin, or `opts.guest` for an empty password when the reply does
   * not say) also forgets any earlier admin session, because the repeater's
   * ACL entry for us is now the guest one.
   *
   * `opts.guest` marks a blank-password login the user made; it also updates
   * what we know about our ACL entry (#6939). `opts.confirmedAdmin` is for a
   * login known to be admin when the reply does not say.
   */
  async recordAdminSession(
    publicKey: string,
    result: MeshCoreLoginResult | null,
    opts: { guest?: boolean; confirmedAdmin?: boolean } = {},
  ): Promise<void> {
    if (opts.guest) await this.noteBlankLogin(publicKey, result);
    else this.unconfirmedAclLogins.delete(publicKey.toLowerCase());
    // The ACL role byte is the authority when the reply carries it (#6682): a
    // read-only (ro.password) or read-write login is no admin session either.
    const role = meshcoreLoginRole(result);
    const isGuest = role !== null
      ? role !== 'admin'
      : !opts.confirmedAdmin && (result?.isAdmin === false || (result?.isAdmin === undefined && opts.guest === true));
    if (isGuest) {
      await this.clearAdminSession(publicKey);
      return;
    }
    const self = this.getSelfPublicKey();
    if (!self) return;
    try {
      await databaseService.meshcoreAdminSessions.record({
        sourceId: this.sourceId,
        targetPublicKey: publicKey,
        selfPublicKey: self,
        loggedInAt: Date.now(),
        isAdmin: result?.isAdmin ?? null,
      });
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] failed to record admin session: ${(err as Error).message}`);
    }
  }

  /** Forget the remembered session with `publicKey`. Best-effort; sends nothing. */
  async clearAdminSession(publicKey: string): Promise<void> {
    try {
      await databaseService.meshcoreAdminSessions.clear(this.sourceId, publicKey);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] failed to clear admin session: ${(err as Error).message}`);
    }
  }

  /**
   * The stale-session fallback (#5785). Call after a request that followed a
   * RESUMED session got no reply: the remote may have rebooted before its
   * lazy ACL write, or evicted us. Clears the row and logs in fresh ONCE with
   * the saved password. Returns true when the caller should retry its request
   * once; false when it should give up. Never loops.
   */
  /** Public form of {@link retryAfterStaleSession} for the subscription service (#6695). */
  async retryLoginAfterStaleSession(publicKey: string, floodGate?: AutoFloodGate): Promise<boolean> {
    return this.retryAfterStaleSession(publicKey, floodGate);
  }

  private async retryAfterStaleSession(publicKey: string, floodGate?: AutoFloodGate): Promise<boolean> {
    logger.info(
      `[MeshCore:${this.sourceId}] No reply on a resumed session with ${publicKey.substring(0, 8)}…; ` +
        'forgetting it and logging in again once',
    );
    await this.clearAdminSession(publicKey);
    return (await this.ensureSavedLoginDetailed(publicKey, { fresh: true, floodGate })) === 'logged_in';
  }

  // ============ Room Server Support ============

  /**
   * Login to a room server. Uses the same underlying login command but
   * tracks state in roomLoggedInNodes so the UI can show login status.
   */
  async loginToRoom(publicKey: string, password: string): Promise<boolean> {
    return (await this.loginToRoomWithOutcome(publicKey, password)) === 'ok';
  }

  /**
   * `loginToRoom` that reports WHY it failed, for callers that must not keep
   * retrying a password the room server has already refused.
   *
   * The retry loop exists because a login round-trip is easily dropped on a
   * lossy LoRa link, so a single miss must not be read as "wrong password".
   * An explicit 0x86 refusal is the opposite case — it is the room server's
   * final answer, so we stop at once instead of spending two more floods to
   * be told the same thing.
   */
  async loginToRoomWithOutcome(
    publicKey: string,
    password: string,
    opts: MeshCoreLoginOptions = {},
  ): Promise<MeshCoreLoginRetryOutcome> {
    this.requireTransmit();
    const { outcome } = await this.loginToNodeWithRetry(publicKey, password, opts);
    if (outcome === 'ok') {
      this.roomLoggedInNodes.set(publicKey, { loggedIn: true, loginTime: Date.now() });
    } else if (outcome === 'rejected') {
      logger.warn(`[MeshCore] Room ${publicKey.substring(0, 8)}… refused the password, not retrying`);
    }
    return outcome;
  }

  isRoomLoggedIn(publicKey: string): boolean {
    return this.roomLoggedInNodes.get(publicKey)?.loggedIn ?? false;
  }

  getRoomServers(): MeshCoreContact[] {
    const rooms: MeshCoreContact[] = [];
    for (const c of this.contacts.values()) {
      if (c.advType === 3) rooms.push(c);
    }
    return rooms;
  }

  /**
   * Send a post to a room server. The protocol sends a plain DM to the
   * room's pubkey; the room server adds it to the post queue. The locally-
   * stored copy is tagged messageType='room_post' for filtering.
   */
  async sendRoomPost(text: string, roomPublicKey: string): Promise<boolean> {
    if (!this.connected) {
      logger.error('[MeshCore] Not connected');
      return false;
    }
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      logger.warn('[MeshCore] Repeaters cannot send messages');
      return false;
    }
    this.requireTransmit();
    try {
      const response = await this.sendBridgeCommand('send_message', {
        text,
        to: roomPublicKey,
      });
      if (response.success) {
        // A room post is a DM to the room server, so the radio hands back the
        // same ack CRC and timeout estimate (#5682). The room server acks a
        // post it stored; it sends nothing to a client that is not logged in
        // or has read-only (guest) access.
        const ackCrc: number | null = response.data?.expectedAckCrc ?? null;
        const estTimeout: number | null = response.data?.estTimeout ?? null;
        const tracked = ackCrc != null && ackCrc !== 0 && estTimeout != null;
        const msgId = `sent-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
        const sentMessage: MeshCoreMessage = {
          id: msgId,
          fromPublicKey: this.localNode?.publicKey || 'local',
          // Label self-sent room posts by our own name in the Unified feed
          // rather than the raw public key (#4194); see the channel/DM send site.
          fromName: this.localNode?.name ?? undefined,
          toPublicKey: roomPublicKey,
          text,
          timestamp: Date.now(),
          receivedAt: Date.now(),
          sourceId: this.sourceId,
          messageType: 'room_post',
          expectedAckCrc: tracked ? ackCrc : undefined,
          estTimeout: tracked ? estTimeout : undefined,
          deliveryStatus: tracked ? 'sent' : undefined,
        };
        void this.addMessage(sentMessage);
        this.emit('message', sentMessage);
        dataEventEmitter.emitMeshCoreMessage(sentMessage, this.sourceId);
        this.recordMessageEvent(msgId, 'submitted', 'observed');
        if (tracked) this.scheduleRoomPostAckTimeout(ackCrc, msgId, estTimeout);
        return true;
      }
      logger.error('[MeshCore] Room post send failed:', response.error);
      return false;
    } catch (error) {
      logger.error('[MeshCore] Failed to send room post:', error);
      return false;
    }
  }

  /**
   * Wait for a room post's ack (#5682). No ack inside the radio's estimate
   * (plus the DM margin) settles the post as not confirmed. Nothing is resent:
   * retrying a room post is a mesh-traffic decision this does not make.
   */
  private scheduleRoomPostAckTimeout(ackCrc: number, messageId: string, estTimeout: number): void {
    const existing = this.pendingRoomPostAcks.get(ackCrc);
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      const pending = this.pendingRoomPostAcks.get(ackCrc);
      if (!pending || pending.messageId !== messageId) return;
      this.pendingRoomPostAcks.delete(ackCrc);
      // `failDmDelivery` is the shared "no ack, we concluded it ourselves" seam.
      this.failDmDelivery(messageId, ackCrc);
    }, Math.round(estTimeout * MeshCoreManager.DM_ACK_TIMEOUT_MARGIN));
    this.pendingRoomPostAcks.set(ackCrc, { messageId, timer });
  }

  /**
   * Find THE contact whose publicKey starts with the given hex prefix.
   *
   * Returns `undefined` when nothing matches AND when more than one contact
   * matches (#5349). Picking the first of several would silently attribute a
   * name, a reply, or a DM to whichever colliding contact happened to be
   * inserted first. The MeshCore frames that carry a 6-byte prefix practically
   * never collide, but 1-3 byte route hashes routinely do on a busy mesh.
   * Callers that can disambiguate with extra context (e.g. "only repeaters")
   * should use `resolveContactsByPrefix` and choose themselves.
   */
  resolveContactByPrefix(prefix: string): MeshCoreContact | undefined {
    if (!prefix) return undefined;
    const exact = this.contacts.get(prefix);
    if (exact) return exact;
    const matches = this.resolveContactsByPrefix(prefix);
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * Friendly name for a 1-3 byte route-hop hash, or null when it cannot be
   * attributed to exactly one relay (#5349). Hop hashes collide routinely on a
   * busy mesh, and only a repeater or room server can appear in a path, so the
   * candidates are narrowed to those before requiring a unique match.
   */
  nameForRelayHash(hash: string): string | null {
    const relays = this.resolveContactsByPrefix(hash).filter(
      (c) => c.advType === MeshCoreDeviceType.REPEATER || c.advType === MeshCoreDeviceType.ROOM_SERVER,
    );
    if (relays.length !== 1) return null;
    return relays[0].advName || relays[0].name || null;
  }

  /**
   * Every contact whose publicKey starts with the given hex prefix
   * (case-insensitive). Empty prefix matches nothing.
   */
  resolveContactsByPrefix(prefix: string): MeshCoreContact[] {
    if (!prefix) return [];
    const needle = prefix.toLowerCase();
    const out: MeshCoreContact[] = [];
    for (const c of this.contacts.values()) {
      if (c.publicKey && c.publicKey.toLowerCase().startsWith(needle)) out.push(c);
    }
    return out;
  }

  // ============ Repeater neighbours poll (#5500) ============

  /**
   * Arm the Repeater neighbours poll. REPEATER sources only; runs only while
   * connected. It sends ONLY the serial-local `neighbors` command, which costs
   * zero airtime (never `advert`, `advert.zerohop` or `discover.neighbors`),
   * so receive-only mode doesn't apply.
   *
   * The first poll waits `REPEATER_NEIGHBORS_INITIAL_DELAY_MS` after connect,
   * or the rest of the interval since the previous poll — whichever is longer
   * — so a reconnect never polls early.
   */
  private startRepeaterNeighborsPoll(): void {
    this.stopRepeaterNeighborsPoll();
    if (this.deviceType !== MeshCoreDeviceType.REPEATER) return;
    this.scheduleRepeaterNeighborsPoll(nextRepeaterNeighborsPollDelay(this.lastRepeaterNeighborsPollAt, Date.now()));
  }

  private stopRepeaterNeighborsPoll(): void {
    if (this.repeaterNeighborsTimer) {
      clearTimeout(this.repeaterNeighborsTimer);
      this.repeaterNeighborsTimer = null;
    }
  }

  private scheduleRepeaterNeighborsPoll(delayMs: number): void {
    const timer = setTimeout(() => {
      this.repeaterNeighborsTimer = null;
      void this.runRepeaterNeighborsPollTick().finally(() => {
        // Re-arm unless we disconnected meanwhile, or a reconnect already
        // armed a fresh timer.
        if (this.connected && this.deviceType === MeshCoreDeviceType.REPEATER && this.repeaterNeighborsTimer === null) {
          this.scheduleRepeaterNeighborsPoll(REPEATER_NEIGHBORS_POLL_INTERVAL_MS);
        }
      });
    }, delayMs);
    timer.unref?.();
    this.repeaterNeighborsTimer = timer;
  }

  /**
   * One poll tick. Skips (rather than queues) when a CLI command is already
   * in flight, so a slow console session can't pile polls up behind it.
   */
  async runRepeaterNeighborsPollTick(): Promise<'polled' | 'skipped-busy' | 'skipped-disconnected' | 'failed'> {
    if (!this.connected || this.deviceType !== MeshCoreDeviceType.REPEATER || !this.serialPort?.isOpen) {
      return 'skipped-disconnected';
    }
    if (this.isRepeaterCliBusy()) {
      logger.debug(`[MeshCore:${this.sourceId}] Repeater neighbours poll skipped: a CLI command is in flight`);
      return 'skipped-busy';
    }
    this.lastRepeaterNeighborsPollAt = Date.now();
    try {
      const reply = await this.sendRepeaterCommand('neighbors', 5000, { idleGapMs: REPEATER_NEIGHBORS_IDLE_GAP_MS });
      const result = await this.ingestRepeaterNeighborsReply(reply);
      logger.debug(`[MeshCore:${this.sourceId}] Repeater neighbours poll: ${result?.length ?? 0} resolved`);
      return 'polled';
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Repeater neighbours poll failed: ${(err as Error).message}`);
      return 'failed';
    }
  }

  /**
   * Turn a local `neighbors` reply into Nodes-list rows and neighbour-graph
   * rows (#5500).
   *
   * Each 8-hex prefix resolves against `meshcore_nodes` from ANY source; only
   * a single distinct key counts. Zero or several matches are skipped — never
   * guessed, never stored as a prefix stub. A resolved neighbour is upserted
   * into THIS source's `meshcore_nodes`, copying name/advType/position from
   * the resolved row, with `snr` in dB (the CLI prints SNR×4) and
   * `lastHeard = now − secs_ago`. The graph rows are keyed by the repeater's
   * real key from `get public.key`; without it they are skipped.
   *
   * Returns null when the device says the command is not supported.
   */
  async ingestRepeaterNeighborsReply(
    reply: string,
  ): Promise<Array<{ publicKey: string; name: string | null; snr: number; lastHeardSecs: number }> | null> {
    const parsed = parseMeshcoreNeighborsResponse(reply);
    if (parsed === null) return null;

    const now = Date.now();
    const self = this.repeaterPublicKey;
    const resolved: Array<{ publicKey: string; name: string | null; snr: number; lastHeardSecs: number }> = [];

    for (const entry of parsed) {
      let candidates: DbMeshCoreNode[];
      try {
        candidates = await databaseService.meshcore.findNodesByPublicKeyPrefix(entry.pubkeyPrefix);
      } catch (err) {
        logger.warn(`[MeshCore:${this.sourceId}] neighbour prefix lookup failed: ${(err as Error).message}`);
        continue;
      }
      const match = resolveNeighbourPrefix(entry.pubkeyPrefix, candidates);
      if (!match) {
        logger.debug(`[MeshCore:${this.sourceId}] neighbour ${entry.pubkeyPrefix}: no unique match, skipped`);
        continue;
      }
      if (self && match.publicKey === self) continue;

      // Keep this source's own spelling of the key if it already has a row,
      // so the upsert updates it rather than adding a case-variant twin.
      const own = candidates.find((c) => c.sourceId === this.sourceId && c.publicKey.toLowerCase() === match.publicKey);
      const publicKey = own?.publicKey ?? match.publicKey;
      const lastHeardSecs = Math.max(0, entry.lastHeardSecondsAgo);
      const lastHeard = now - lastHeardSecs * 1000;
      const row = match.row;
      const name = row.name ?? null;
      // The firmware only puts zero-hop REPEATER adverts in this table.
      const advType = (typeof row.advType === 'number' && row.advType !== MeshCoreDeviceType.UNKNOWN)
        ? row.advType
        : MeshCoreDeviceType.REPEATER;
      const hasPosition = typeof row.latitude === 'number' && typeof row.longitude === 'number';

      try {
        await databaseService.meshcore.upsertNode(
          {
            publicKey,
            name: name ?? undefined,
            advType,
            latitude: hasPosition ? row.latitude! : undefined,
            longitude: hasPosition ? row.longitude! : undefined,
            snr: entry.snr,
            lastHeard,
            // The marker that this node IS a zero-hop neighbour (#5553). The
            // RAW-advert ingest never writes it.
            repeaterNeighborAt: now,
          },
          this.sourceId,
        );
      } catch (err) {
        logger.warn(`[MeshCore:${this.sourceId}] failed to upsert neighbour ${publicKey.substring(0, 12)}…: ${(err as Error).message}`);
        continue;
      }
      // The stored row, not this poll's fields alone: the client replaces its
      // contact record with the event, so a partial one would blank what an
      // advert already stored (#5632).
      try {
        await this.emitStoredContact(publicKey);
      } catch (err) {
        logger.debug(`[MeshCore:${this.sourceId}] neighbour contact push failed: ${(err as Error).message}`);
      }
      resolved.push({ publicKey, name, snr: entry.snr, lastHeardSecs });
    }

    if (!self) {
      logger.debug(`[MeshCore:${this.sourceId}] repeater public key unknown; neighbour graph rows not stored`);
      return resolved;
    }
    const rows = resolved.map((r) => ({ neighborPublicKey: r.publicKey, snr: r.snr, lastHeardSecs: r.lastHeardSecs }));
    await this.recordNeighbourSnr(self, rows);
    try {
      const truncated = isNeighborsReplyPossiblyTruncated(reply);
      if (truncated) {
        // The firmware caps the reply at ~134 chars, so older neighbours may
        // be missing: merge, as the #5413 partial-read path does.
        const stored = await databaseService.meshcore.getNeighborsForReporter(this.sourceId, self);
        const merged = mergeNeighbourRows(rows, stored, MeshCoreManager.REPEATER_MAX_NEIGHBOURS, parsed.length, now);
        await databaseService.meshcore.insertNeighborsBatch(this.sourceId, self, merged);
      } else {
        await databaseService.meshcore.insertNeighborsBatch(this.sourceId, self, rows);
      }
      // #6274: only the rows this reply returned (`resolved`), never the merged
      // set. A truncated reply is a partial read: absence proves nothing.
      await this.watchNeighbours(
        self,
        resolved.map((r) => ({ neighborKey: r.publicKey.toLowerCase(), heardSecondsAgo: r.lastHeardSecs, snr: r.snr })),
        // An entry we could not resolve to a unique key is a missing row too.
        !truncated && resolved.length === parsed.length,
      );
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] failed to persist repeater neighbours: ${(err as Error).message}`);
    }
    return resolved;
  }

  /** Firmware `MAX_NEIGHBOURS` for simple_repeater — the cap on a merged set. */
  private static readonly REPEATER_MAX_NEIGHBOURS = 50;

  /**
   * Request and store neighbor data from a MeshCore repeater.
   *
   * @param publicKey — target repeater's 64-char hex key (remote request via
   *   companion bridge). Omit for local repeater (serial CLI).
   * @returns Resolved neighbor entries, or null if the device said "not supported".
   */
  async requestNeighbors(publicKey?: string): Promise<{
    neighbors: Array<{ publicKey: string; name: string | null; snr: number; lastHeardSecs: number }>;
  } | null> {
    // Validate-and-extract: the user-supplied publicKey is either absent
    // (route to local CLI) or must be a 64-char lowercase hex string
    // (route to remote CLI with that target). The validator returns the
    // normalised key as a *new variable* so downstream branching reads
    // the sanitised value rather than the user input — this is what
    // CodeQL recognises as a sanitiser barrier for js/user-controlled-bypass.
    const sanitizedTargetKey = validateMeshCorePubKey(publicKey);

    let reply: string;
    if (sanitizedTargetKey !== null) {
      // Log in with the SAVED password (repeaters gate `neighbors` behind a
      // guest/admin password). Never anonymous-login: an empty-password login
      // downgrades to anonymous and the command returns nothing.
      const login = await this.ensureSavedLoginDetailed(sanitizedTargetKey);
      let result;
      try {
        result = await this.sendCliCommand(sanitizedTargetKey, 'neighbors');
      } catch (err) {
        // A resumed session that gets no reply may be stale (#5785): one
        // fresh login, one retry, then the original error.
        if (
          login !== 'resumed' ||
          !/timed out/i.test((err as Error).message) ||
          !(await this.retryAfterStaleSession(sanitizedTargetKey))
        ) {
          throw err;
        }
        result = await this.sendCliCommand(sanitizedTargetKey, 'neighbors');
      }
      reply = result.reply;
    } else if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      // Local Repeater (#5500): the same ingest the 5-minute poll uses —
      // DB-backed prefix resolution, this source's Nodes list, and the
      // neighbour graph keyed by the repeater's real public key.
      if (!this.connected) throw new Error('MeshCore source not connected');
      const localReply = await this.sendRepeaterCommand('neighbors', 10_000, { idleGapMs: REPEATER_NEIGHBORS_IDLE_GAP_MS });
      const neighbors = await this.ingestRepeaterNeighborsReply(localReply);
      return neighbors === null ? null : { neighbors };
    } else {
      const result = await this.sendLocalCliCommand('neighbors');
      reply = result.reply;
    }

    const parsed = parseMeshcoreNeighborsResponse(reply);
    if (parsed === null) return null;

    const reporterKey = sanitizedTargetKey ?? this.localNode?.publicKey;
    if (!reporterKey) {
      logger.warn(`[MeshCore:${this.sourceId}] requestNeighbors: no reporter key available`);
      return { neighbors: [] };
    }

    const resolved: Array<{ publicKey: string; name: string | null; snr: number; lastHeardSecs: number }> = [];
    for (const entry of parsed) {
      const contact = this.resolveContactByPrefix(entry.pubkeyPrefix);
      if (!contact) {
        logger.debug(`[MeshCore:${this.sourceId}] neighbor prefix ${entry.pubkeyPrefix} not in contact list, skipping`);
        continue;
      }
      resolved.push({
        publicKey: contact.publicKey,
        name: contact.advName ?? contact.name ?? null,
        snr: entry.snr,
        lastHeardSecs: entry.lastHeardSecondsAgo,
      });
    }

    try {
      await databaseService.meshcore.insertNeighborsBatch(
        this.sourceId,
        reporterKey,
        resolved.map((r) => ({
          neighborPublicKey: r.publicKey,
          snr: r.snr,
          lastHeardSecs: r.lastHeardSecs,
        })),
      );
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] failed to persist neighbors: ${(err as Error).message}`);
    }

    return { neighbors: resolved };
  }

  /**
   * In-flight CLI commands keyed by the target's pubkey *prefix* (first 12
   * hex chars / 6 bytes). MeshCore ContactMsgRecv only carries the 6-byte
   * prefix on the wire, so reply correlation has to match that width.
   *
   * Two distinct contacts colliding on a 6-byte prefix is a 2^-48 event;
   * we tolerate it by serializing per-prefix (next entry below) so the
   * earlier command always resolves first.
   */
  private pendingCliReplies: Map<string, {
    prefixKey: string;
    resolve: (text: string) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    sentAt: number;
  }> = new Map();

  /**
   * Per-prefix promise chain so only one CLI command is in flight at a
   * time per remote. MeshCore has no request IDs; serialization is the
   * only way to make reply-routing unambiguous.
   */
  private cliCommandLocks: Map<string, Promise<unknown>> = new Map();

  /**
   * Rewrite the firmware `clock sync` CLI verb into the absolute
   * `time <epoch>` verb, stamped with the server's authoritative wall clock
   * at send time (issue #3954).
   *
   * MeshCore's `clock sync` (CommonCLI.cpp) sets the RTC to the
   * *sender_timestamp* of the incoming command frame — NOT to any live clock:
   *   - over the local serial CLI the firmware hard-codes sender_timestamp=0
   *     (the local-access marker), so `clock sync` is ALWAYS rejected with
   *     "clock cannot go backwards" and the RTC never moves;
   *   - over remote-admin (CliData DM) it uses the *sending* node's RTC, which
   *     MeshMonitor's local companion never keeps synced, so the target
   *     inherits our drift (the reported "~22 minutes behind").
   *
   * The `time <epoch>` verb instead sets the RTC directly from the epoch in the
   * command text (independent of sender_timestamp), so it works over BOTH
   * transports and reflects real current time. The firmware still enforces its
   * own "can't go backwards" guard (secs > curr) — identical to `clock sync` —
   * so this is not a behavioural regression, only a correct time source.
   */
  private rewriteClockSync(command: string): string {
    if (command.trim().toLowerCase() === 'clock sync') {
      return `time ${Math.floor(Date.now() / 1000)}`;
    }
    return command;
  }

  /**
   * Send a CLI command to a remote MeshCore node and await its reply.
   *
   * The command is sent as an encrypted DM with txtType=CliData; the remote
   * runs it through CommonCLI::handleCommand() and replies as another
   * txtType=CliData message. Single-packet only (≈130–180B LoRa MTU); long
   * outputs are truncated at the firmware level.
   *
   * Caller is responsible for having an active admin session — call
   * loginToNode() (or ensureGuestLogin() for read-only ops) first. A guest
   * session is enough for `ver`, `stats`, `neighbors` etc.; mutating
   * commands require admin permission.
   *
   * @throws if the publicKey is malformed, the backend isn't a Companion,
   *         or the remote does not reply within `timeoutMs`.
   */
  async sendCliCommand(
    publicKey: string,
    command: string,
    opts: { timeoutMs?: number } = {},
  ): Promise<{ reply: string; elapsedMs: number }> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      throw new Error('Remote-admin CLI requires Companion firmware');
    }
    if (!this.connected) {
      throw new Error('MeshCore source not connected');
    }
    const normalizedKey = publicKey.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(normalizedKey)) {
      throw new Error('publicKey must be a 64-char hex string');
    }
    const trimmed = this.rewriteClockSync(command.trim());
    if (trimmed.length === 0) {
      throw new Error('CLI command must be non-empty');
    }

    this.requireTransmit();

    // A Companion target (advType 1) takes TXT_TYPE_CLI_COMMAND, which this
    // radio can only send on fw 1.18.0+ (#5867). Repeaters keep CliData.
    const toCompanion = this.contacts.get(normalizedKey)?.advType === 1;
    if (toCompanion && !(await this.companionHasNativeCli())) {
      throw new Error('Remote CLI to a companion needs firmware 1.18.0 or later on this radio');
    }

    const prefixKey = normalizedKey.substring(0, 12);
    const timeoutMs = opts.timeoutMs ?? 15_000;

    // Chain onto the per-prefix lock so two callers can't have overlapping
    // pending entries for the same target. The chain itself ignores prior
    // rejections — each command is independent.
    const prior = this.cliCommandLocks.get(prefixKey) ?? Promise.resolve();
    const runNext = prior.catch(() => undefined).then(() =>
      this.runCliCommandLocked(normalizedKey, prefixKey, trimmed, timeoutMs, toCompanion),
    );
    this.cliCommandLocks.set(prefixKey, runNext);
    try {
      const answer = await runNext;
      if (this.unconfirmedAclLogins.has(normalizedKey)) {
        // Only an admin gets a CLI reply, so the blank login was one (#6939).
        await this.setAclLogin(normalizedKey, true);
        await this.recordAdminSession(normalizedKey, null, { confirmedAdmin: true });
      }
      return answer;
    } finally {
      // If this is still the head of the chain, clear the slot so the
      // map doesn't grow without bound. A subsequent caller would have
      // already chained onto `runNext`.
      if (this.cliCommandLocks.get(prefixKey) === runNext) {
        this.cliCommandLocks.delete(prefixKey);
      }
    }
  }

  private runCliCommandLocked(
    fullKey: string,
    prefixKey: string,
    command: string,
    timeoutMs: number,
    toCompanion = false,
  ): Promise<{ reply: string; elapsedMs: number }> {
    this.requireTransmit();
    return new Promise<{ reply: string; elapsedMs: number }>((resolve, reject) => {
      // A stale pending entry should be impossible because of the
      // per-prefix lock, but guard against it: an entry left over from a
      // crashed prior call would silently steal our reply.
      const existing = this.pendingCliReplies.get(prefixKey);
      if (existing) {
        clearTimeout(existing.timer);
        existing.reject(new Error('Superseded by new CLI command on same prefix'));
        this.pendingCliReplies.delete(prefixKey);
      }

      const sentAt = Date.now();
      const timer = setTimeout(() => {
        this.pendingCliReplies.delete(prefixKey);
        // A companion that has not allowed us remote CLI sends nothing back.
        reject(new Error(toCompanion
          ? `CLI command timed out after ${timeoutMs}ms. The contact may not allow remote CLI from this radio, or runs firmware before 1.18.0.`
          : `CLI command timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pendingCliReplies.set(prefixKey, {
        prefixKey,
        resolve: (text: string) => resolve({ reply: text, elapsedMs: Date.now() - sentAt }),
        reject,
        timer,
        sentAt,
      });

      // A CLI command to a remote node floods when its path is unknown, so it
      // carries the default scope (#3667). The scope assertion is serialised
      // with all other sends; if it fails the command rejects rather than
      // leaving un-scoped.
      //
      // Intentionally fire-and-forget (`void` + `.then`/`.catch`) rather than
      // `await`ed: we're already inside the per-prefix `cliCommandLocks` chain,
      // and awaiting the global `sendScopeLock` here would nest the two locks.
      // Keeping it non-awaited means neither lock is held while waiting on the
      // other. A scope-assert failure still surfaces — it rejects via the
      // `.catch` below, which clears the timer and rejects the outer promise.
      void this.sendWithDefaultScope(() => this.sendBridgeCommand('send_cli', {
        public_key: fullKey,
        text: command,
        ...(toCompanion ? { txt_type: 'command' } : {}),
      }, timeoutMs))
        .then((resp) => {
          if (!resp.success) {
            clearTimeout(timer);
            this.pendingCliReplies.delete(prefixKey);
            reject(
              resp.error === MESHCORE_CONTACT_NOT_ON_DEVICE
                ? new MeshCoreContactNotOnDeviceError(fullKey)
                : new Error(resp.error || 'send_cli failed'),
            );
          }
          // Success means the firmware accepted the outbound frame; the
          // actual reply still arrives asynchronously via cli_reply.
        })
        .catch((err) => {
          clearTimeout(timer);
          this.pendingCliReplies.delete(prefixKey);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  /**
   * Send a CLI command to the LOCALLY connected MeshCore node.
   *
   * Dispatch depends on the connected firmware:
   *  - Repeater / Room Server: forwards to `sendRepeaterCommand`, which
   *    drives the device's native serial text CLI. Whatever the device
   *    prints comes back as `reply`.
   *  - Companion on fw 1.18.0+ (protocol v14): the firmware's own text CLI
   *    via CMD_RUN_CLI_COMMAND (#5866), except the verbs it lacks (stats,
   *    clock, advert, help), which stay on the synthetic interpreter.
   *  - Older Companion: a small synthetic-CLI interpreter that maps a
   *    handful of read-only verbs (ver, stats, clock, advert) to existing
   *    bridge commands and formats the structured response as text.
   *
   * No password / login flow — the local node is physically connected,
   * so there is no admin ACL to authenticate against. The HTTP route
   * separately gates this on the `configuration:write` permission.
   */
  async sendLocalCliCommand(
    command: string,
    opts: { timeoutMs?: number } = {},
  ): Promise<{ reply: string; elapsedMs: number }> {
    if (!this.connected) {
      throw new Error('MeshCore source not connected');
    }
    const trimmed = command.trim();
    if (trimmed.length === 0) {
      throw new Error('Command must be non-empty');
    }
    // One serial line per call (#6649): an embedded CR/LF would run several
    // commands, and the receive-only check below sees only the first verb.
    if (/[\r\n]/.test(trimmed)) {
      throw new Error('Command must be a single line');
    }
    if (this.receiveOnly && isTransmittingLocalCliVerb(trimmed)) {
      throw new TxDisabledError(MESHCORE_RECEIVE_ONLY_MESSAGE);
    }
    const sentAt = Date.now();
    const timeoutMs = opts.timeoutMs ?? 10_000;

    if (this.deviceType === MeshCoreDeviceType.REPEATER || this.deviceType === MeshCoreDeviceType.ROOM_SERVER) {
      // `clock sync` over the direct serial CLI is a firmware no-op
      // (sender_timestamp=0 → "clock cannot go backwards"); rewrite it to the
      // absolute `time <epoch>` verb so the RTC actually gets set (#3954).
      const reply = await this.sendRepeaterCommand(this.rewriteClockSync(trimmed), timeoutMs);
      // A flood advert typed at the console counts against the automated
      // flood floor like any other manual flood. Judge by the reply, not the
      // verb: firmware without `advert.zerohop` floods on it too.
      const verb = trimmed.split(/\s+/)[0]?.toLowerCase() ?? '';
      if ((verb === 'advert' || verb === 'advert.zerohop') && classifyRepeaterAdvertReply(reply) === 'flood') {
        await this.recordFloodAdvert();
      }
      return { reply, elapsedMs: Date.now() - sentAt };
    }

    if (this.deviceType === MeshCoreDeviceType.COMPANION) {
      const verb = trimmed.split(/\s+/)[0]?.toLowerCase() ?? '';
      const native = await this.companionHasNativeCli();
      if (native && !COMPANION_SYNTHETIC_CLI_VERBS.has(verb)) {
        const reply = await this.runNativeCompanionCli(trimmed, verb, timeoutMs);
        return { reply, elapsedMs: Date.now() - sentAt };
      }
      const reply = await this.runSyntheticLocalCli(trimmed, native);
      return { reply, elapsedMs: Date.now() - sentAt };
    }

    throw new Error('Local CLI not available for this device type');
  }

  /**
   * True when the connected Companion speaks companion protocol v14+
   * (fw 1.18.0), which added CMD_RUN_CLI_COMMAND (#5866). The protocol byte
   * is DeviceInfo's `fw ver`; v1.16/v1.17 report 13. Reads it once if the
   * telemetry poller has not stamped it yet.
   */
  /**
   * The group-data payload for a channel message that is one MCOimg picture
   * (#6680), or null to send it as text: not a picture, the radio predates
   * CMD_SEND_CHANNEL_DATA (companion code < 11), or the envelope with our
   * name would pass 165 bytes. Reads the code once if the poller has not.
   */
  private async channelPictureDatagram(text: string): Promise<Uint8Array | null> {
    if (!isMcoImageCandidate(text) || !this.localNode) return null;
    if (!(await this.supportsChannelData())) return null;
    return encodeMcoChannelDatagram(text, this.localNode.name ?? '');
  }

  /**
   * True when a channel picture from this source goes as group data
   * (companion code 11+, #6680). Reads the code once if the poller has not;
   * the predicate is the one the client uses for its byte budget.
   */
  async supportsChannelData(): Promise<boolean> {
    if (!this.localNode || this.deviceType !== MeshCoreDeviceType.COMPANION) return false;
    if (this.localNode.firmwareVer === undefined) {
      const info = await this.deviceQuery();
      if (info) this.applyDeviceInfo(info);
    }
    return meshcoreChannelDataAvailable({ isChannel: true, firmwareVer: this.localNode?.firmwareVer });
  }

  private async companionHasNativeCli(): Promise<boolean> {
    if (!this.localNode) return false;
    if (this.localNode.firmwareVer === undefined) {
      const info = await this.deviceQuery();
      if (info) this.applyDeviceInfo(info);
    }
    return companionHasNativeCli(this.localNode.firmwareVer);
  }

  /**
   * Run one line through the Companion's own text CLI (fw 1.18.0+, #5866).
   * `reboot`, `poweroff` and `shutdown` never answer (the board restarts or
   * powers off inside the handler), so a timeout on those reads as sent.
   */
  private async runNativeCompanionCli(command: string, verb: string, timeoutMs: number): Promise<string> {
    if (new TextEncoder().encode(command).length > COMPANION_NATIVE_CLI_MAX_BYTES) {
      throw new Error(`Command too long for the companion CLI (max ${COMPANION_NATIVE_CLI_MAX_BYTES} bytes)`);
    }
    const noReply = verb === 'reboot' || verb === 'poweroff' || verb === 'shutdown';
    const waitMs = noReply ? Math.min(timeoutMs, 3_000) : timeoutMs;
    try {
      const response = await this.sendBridgeCommand('run_cli', { command, timeout_ms: waitMs }, waitMs + 2_000);
      if (!response.success) throw new Error(response.error || 'run_cli failed');
      const reply = String(response.data?.reply ?? '').trim();
      // The firmware marks a value with a leading "> " ("> 915.0"); drop it.
      return reply.replace(/^>\s?/, '') || 'OK';
    } catch (err) {
      if (noReply && err instanceof Error && /timed out/i.test(err.message)) {
        return verb === 'reboot' ? 'Reboot sent; the device is restarting' : 'Power-off sent; the device is shutting down';
      }
      throw err;
    }
  }

  /**
   * Synthetic CLI for Companion firmware. Companion devices speak only
   * the binary companion protocol on the wire; this method gives the
   * UI the same "type a command, see structured output" shape as the
   * Repeater path by mapping a small command vocabulary to existing
   * bridge commands and formatting the result as readable text.
   *
   * Unrecognized commands return a usage hint instead of throwing —
   * matches the Repeater path's behavior for the same input.
   */
  private async runSyntheticLocalCli(command: string, nativeCli = false): Promise<string> {
    const parts = command.split(/\s+/);
    const verb = parts[0]?.toLowerCase() ?? '';
    const arg = parts[1]?.toLowerCase() ?? '';

    if (verb === 'ver' || verb === 'version') {
      const response = await this.sendBridgeCommand('device_query', {});
      if (!response.success) throw new Error(response.error || 'device_query failed');
      const d = response.data || {};
      const lines: string[] = [];
      if (d['fw ver'] !== undefined) lines.push(`Firmware: ${d['fw ver']}`);
      if (d.ver) lines.push(`Version: ${d.ver}`);
      if (d.fw_build) lines.push(`Build: ${d.fw_build}`);
      if (d.model) lines.push(`Model: ${d.model}`);
      return lines.length > 0 ? lines.join('\n') : 'No device info reported';
    }

    if (verb === 'stats') {
      const type = arg === 'radio' || arg === 'packets' ? arg : 'core';
      const response = await this.sendBridgeCommand('get_stats', { type });
      if (!response.success) throw new Error(response.error || 'get_stats failed');
      const d = response.data || {};
      const lines = Object.entries(d)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${k}: ${v}`);
      return lines.length > 0 ? `[${type}]\n${lines.join('\n')}` : `[${type}] (no data)`;
    }

    if (verb === 'clock' || verb === 'time') {
      const response = await this.sendBridgeCommand('get_device_time', {});
      if (!response.success) throw new Error(response.error || 'get_device_time failed');
      const epoch = response.data?.time;
      if (typeof epoch !== 'number') return 'Device clock unavailable';
      return `${epoch}\n${new Date(epoch * 1000).toISOString()}`;
    }

    // Same verbs as the repeater firmware CLI: `advert` floods,
    // `advert.zerohop` stays in direct radio range. Both go through
    // sendAdvert() so a flood carries the default scope and stamps the
    // automated flood floor like any other manual flood.
    if (verb === 'advert' || verb === 'advert.zerohop') {
      const mode: MeshCoreAdvertMode = verb === 'advert' ? 'flood' : 'zero_hop';
      const ok = await this.sendAdvert(mode);
      if (!ok) throw new Error('send_advert failed');
      return mode === 'flood' ? 'Advert sent (flood)' : 'Advert sent (zero-hop)';
    }

    if (verb === 'help' || verb === '?') {
      const lines = [
        'Available local commands (Companion):',
        '  ver           — firmware version + model',
        '  stats [core|radio|packets] — local device stats',
        '  clock         — device time',
        '  advert.zerohop — advert to nodes in direct radio range',
        '  advert        — flood advert across the whole mesh (costly)',
        '  help          — this list',
      ];
      if (nativeCli) {
        lines.push(
          '',
          'Firmware CLI (1.18.0+): any other line goes to the device, e.g.',
          '  get radio | get tx | get af | get name | get tz.offset',
          '  set tx <dbm> | set name <name> | set tz.offset <h>',
          '  get wifi.status | get wifi.ip   (WiFi builds)',
          '  board | reboot | poweroff',
        );
      }
      return lines.join('\n');
    }

    return `Unknown command: ${command}\nType "help" for the list of available commands.`;
  }

  /** Gates for the connected Repeater's firmware (`localNode.ver`; unknown = all open). */
  getRepeaterGates(): RepeaterGates {
    return getRepeaterGates(this.localNode?.ver);
  }

  private requireRepeaterGate(gate: 'powerOff' | 'keyExport' | 'keyImport', what: string, min: string): void {
    if (!this.getRepeaterGates()[gate]) {
      throw new MeshCoreDeviceCommandError(
        'FIRMWARE_UNSUPPORTED',
        `${what} needs repeater firmware ${min} or newer (this repeater reports ${this.localNode?.ver ?? 'unknown'})`,
      );
    }
  }

  /**
   * Send a Repeater CLI verb that never answers (`reboot`, `poweroff`). A short
   * timeout or a link that drops mid-command reads as "sent".
   */
  private async sendRepeaterNoReply(verb: 'reboot' | 'poweroff'): Promise<boolean> {
    try {
      await this.sendRepeaterCommand(verb, 1500);
      logger.debug(`[MeshCore:${this.sourceId}] Repeater ${verb} sent`);
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/serial port not open|closed|disconnect|teardown/i.test(msg)) return true;
      logger.error(`[MeshCore:${this.sourceId}] repeater ${verb} threw: ${msg}`);
      return false;
    }
  }

  /**
   * Power the radio off (P9 #6255). Repeater fw >= 1.15 (`poweroff`); Companion
   * protocol >= 14 (`run_cli poweroff`). The radio stays off until power-cycled.
   * Throws {@link MeshCoreDeviceCommandError}.
   */
  async powerOff(): Promise<void> {
    if (!this.connected || (this.deviceType !== MeshCoreDeviceType.REPEATER && this.deviceType !== MeshCoreDeviceType.COMPANION)) {
      throw new MeshCoreDeviceCommandError('SOURCE_NOT_CONNECTED', 'Power-off needs a connected Repeater or Companion radio');
    }
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      this.requireRepeaterGate('powerOff', 'Power-off', '1.15.0');
      if (!(await this.sendRepeaterNoReply('poweroff'))) {
        throw new MeshCoreDeviceCommandError('COMMAND_FAILED', 'The repeater did not accept the power-off command');
      }
      return;
    }
    if (!(await this.companionHasNativeCli())) {
      throw new MeshCoreDeviceCommandError(
        'FIRMWARE_UNSUPPORTED',
        'Power-off needs Companion protocol 14 (firmware 1.18.0) or newer',
      );
    }
    try {
      await this.runNativeCompanionCli('poweroff', 'poweroff', 3000);
    } catch (error) {
      throw new MeshCoreDeviceCommandError('COMMAND_FAILED', error instanceof Error ? error.message : 'The radio did not accept the power-off command');
    }
  }

  /**
   * Set device name
   */
  async setName(name: string): Promise<boolean> {
    const safeName = this.sanitizeName(name);

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      try {
        const reply = parseCliReply(await this.sendRepeaterCommand(`set name ${safeName}`));
        if (reply.kind === 'error' || reply.kind === 'unknown') {
          logger.warn(`[MeshCore:${this.sourceId}] set name rejected: ${reply.text}`);
          return false;
        }
        if (this.localNode) {
          this.localNode.name = safeName;
        }
        return true;
      } catch (error) {
        logger.error('[MeshCore] Failed to set name:', error);
        return false;
      }
    } else {
      try {
        const response = await this.sendBridgeCommand('set_name', { name: safeName });
        if (response.success && this.localNode) {
          this.localNode.name = safeName;
        }
        return response.success;
      } catch (error) {
        logger.error('[MeshCore] Failed to set name:', error);
        return false;
      }
    }
  }

  /**
   * Set radio parameters
   */
  async setRadio(freq: number, bw: number, sf: number, cr: number): Promise<boolean> {
    this.validateRadioParams(freq, bw, sf, cr);

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      try {
        const reply = parseCliReply(await this.sendRepeaterCommand(`set radio ${freq},${bw},${sf},${cr}`));
        if (reply.kind === 'error' || reply.kind === 'unknown') {
          logger.warn(`[MeshCore:${this.sourceId}] set radio rejected: ${reply.text}`);
          return false;
        }
        return true;
      } catch (error) {
        logger.error('[MeshCore] Failed to set radio:', error);
        return false;
      }
    } else {
      try {
        const response = await this.sendBridgeCommand('set_radio', { freq, bw, sf, cr });
        if (response.success) {
          if (this.localNode) {
            this.localNode.radioFreq = freq;
            this.localNode.radioBw = bw;
            this.localNode.radioSf = sf;
            this.localNode.radioCr = cr;
          }
          try {
            await this.refreshLocalNode();
          } catch (refreshErr) {
            logger.warn('[MeshCore] refreshLocalNode after set_radio failed:', refreshErr);
          }
        }
        return response.success;
      } catch (error) {
        logger.error('[MeshCore] Failed to set radio:', error);
        return false;
      }
    }
  }

  /**
   * Set TX power (dBm). Range: 1–22.
   */
  async setTxPower(power: number): Promise<boolean> {
    if (!Number.isFinite(power) || power < 1 || power > 22) {
      throw new Error('Invalid TX power: must be between 1 and 22 dBm');
    }

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      try {
        const reply = parseCliReply(await this.sendRepeaterCommand(`set tx ${power}`));
        if (reply.kind === 'error' || reply.kind === 'unknown') {
          logger.warn(`[MeshCore:${this.sourceId}] set tx rejected: ${reply.text}`);
          return false;
        }
        return true;
      } catch (error) {
        logger.error('[MeshCore] Failed to set TX power:', error);
        return false;
      }
    } else {
      try {
        const response = await this.sendBridgeCommand('set_tx_power', { power });
        if (response.success) {
          if (this.localNode) {
            this.localNode.txPower = power;
          }
          try {
            await this.refreshLocalNode();
          } catch (refreshErr) {
            logger.warn('[MeshCore] refreshLocalNode after set_tx_power failed:', refreshErr);
          }
        }
        return response.success;
      } catch (error) {
        logger.error('[MeshCore] Failed to set TX power:', error);
        return false;
      }
    }
  }

  /**
   * Set device coordinates (companion only)
   */
  async setCoords(lat: number, lon: number): Promise<boolean> {
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      throw new Error('Invalid latitude: must be between -90 and 90');
    }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
      throw new Error('Invalid longitude: must be between -180 and 180');
    }

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      // P9 #6255: `set lat` / `set lon`, then read both back.
      if (!this.connected) return false;
      try {
        for (const [verb, v] of [['lat', lat], ['lon', lon]] as const) {
          const reply = parseCliReply(await this.sendRepeaterCommand(`set ${verb} ${v}`));
          if (reply.kind !== 'ok') {
            logger.warn(`[MeshCore:${this.sourceId}] repeater set ${verb} failed (${reply.kind}): ${reply.text}`);
            return false;
          }
        }
        for (const [verb, v] of [['lat', lat], ['lon', lon]] as const) {
          const back = parseCliReply(await this.sendRepeaterCommand(`get ${verb}`));
          const got = back.kind === 'value' ? Number(back.value) : NaN;
          if (!Number.isFinite(got) || Math.abs(got - v) > 1e-4) {
            logger.warn(`[MeshCore:${this.sourceId}] repeater ${verb} readback mismatch`);
            return false;
          }
        }
        if (this.localNode) {
          this.localNode.latitude = lat;
          this.localNode.longitude = lon;
        }
        return true;
      } catch (error) {
        logger.error('[MeshCore] Failed to set repeater coords:', error);
        return false;
      }
    }

    try {
      const response = await this.sendBridgeCommand('set_coords', { lat, lon });
      if (response.success && this.localNode) {
        this.localNode.latitude = lat;
        this.localNode.longitude = lon;
      }
      return response.success;
    } catch (error) {
      logger.error('[MeshCore] Failed to set coords:', error);
      return false;
    }
  }

  /**
   * Set advert location policy (companion only)
   * policy: 0 = do not include location in adverts, 1 = include location
   */
  async setAdvertLocPolicy(policy: number): Promise<boolean> {
    if (policy !== 0 && policy !== 1) {
      throw new Error('Invalid advert location policy: must be 0 or 1');
    }

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      logger.warn('[MeshCore] set_advert_loc_policy not supported on repeater');
      return false;
    }

    try {
      const response = await this.sendBridgeCommand('set_advert_loc_policy', { policy });
      if (response.success && this.localNode) {
        this.localNode.advLocPolicy = policy;
      }
      return response.success;
    } catch (error) {
      logger.error('[MeshCore] Failed to set advert loc policy:', error);
      return false;
    }
  }

  private isValidTelemetryMode(mode: unknown): mode is TelemetryMode {
    return mode === 'always' || mode === 'device' || mode === 'never';
  }

  private async setTelemetryMode(
    kind: 'base' | 'loc' | 'env',
    mode: TelemetryMode,
  ): Promise<boolean> {
    if (!this.isValidTelemetryMode(mode)) {
      throw new Error('Invalid telemetry mode: must be always, device, or never');
    }

    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      logger.warn(`[MeshCore] set_telemetry_mode_${kind} not supported on repeater`);
      return false;
    }

    try {
      const response = await this.sendBridgeCommand(`set_telemetry_mode_${kind}`, { mode });
      if (response.success && this.localNode) {
        if (kind === 'base') this.localNode.telemetryModeBase = mode;
        else if (kind === 'loc') this.localNode.telemetryModeLoc = mode;
        else if (kind === 'env') this.localNode.telemetryModeEnv = mode;
      }
      return response.success;
    } catch (error) {
      logger.error(`[MeshCore] Failed to set telemetry mode (${kind}):`, error);
      return false;
    }
  }

  /**
   * Set basic telemetry sharing mode (companion only).
   * mode: 'always' = broadcast, 'device' = only respond to added contacts, 'never' = off.
   */
  async setTelemetryModeBase(mode: TelemetryMode): Promise<boolean> {
    return this.setTelemetryMode('base', mode);
  }

  /**
   * Set location telemetry sharing mode (companion only).
   */
  async setTelemetryModeLoc(mode: TelemetryMode): Promise<boolean> {
    return this.setTelemetryMode('loc', mode);
  }

  /**
   * Set environment telemetry sharing mode (companion only).
   */
  async setTelemetryModeEnv(mode: TelemetryMode): Promise<boolean> {
    return this.setTelemetryMode('env', mode);
  }

  /**
   * Set all "other params" atomically in a single SetOtherParams frame
   * (companion only) — manual-add-contacts, the three telemetry-visibility
   * sections, and the advert location policy. Telemetry modes are the raw 2-bit
   * values (0=off, 1=always, 2=on-request); the backend's converter accepts
   * these numeric values directly. Used by the Virtual Node to forward an app's
   * SetOtherParams(38) in one round-trip instead of several piecemeal patches
   * (issue #3904).
   */
  async setOtherParams(params: {
    manualAddContacts: number;
    telemetryModeBase: number;
    telemetryModeLoc: number;
    telemetryModeEnv: number;
    advLocPolicy: number;
  }): Promise<boolean> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      logger.warn('[MeshCore] set_other_params not supported on repeater');
      return false;
    }
    try {
      const response = await this.sendBridgeCommand('set_other_params', params);
      return response.success;
    } catch (error) {
      logger.error('[MeshCore] Failed to set other params:', error);
      return false;
    }
  }

  // ============ Companion device commands (P8a #6257) ============

  /** Firmware code (DeviceInfo `fw ver`) from which factory reset / multi_acks exist. */
  static readonly COMPANION_CMD_FIRMWARE_MIN = 7;

  /**
   * Common gate for the Companion-only local commands: connected Companion,
   * firmware known and >= `min`. Throws {@link MeshCoreDeviceCommandError}.
   */
  private async requireCompanionFirmware(what: string, min: number | null): Promise<void> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected) {
      throw new MeshCoreDeviceCommandError('SOURCE_NOT_CONNECTED', `${what} needs a connected Companion radio`);
    }
    if (min === null) return;
    let ver = this.localNode?.firmwareVer;
    if (ver === undefined) {
      const info = await this.deviceQuery();
      if (info) this.applyDeviceInfo(info);
      ver = this.localNode?.firmwareVer;
    }
    if (typeof ver !== 'number' || ver < min) {
      throw new MeshCoreDeviceCommandError(
        'FIRMWARE_UNSUPPORTED',
        `${what} needs Companion firmware code ${min} or newer (this radio reports ${ver ?? 'unknown'})`,
      );
    }
  }

  /**
   * Set the Bluetooth PIN (CMD_SET_DEVICE_PIN). 0 = firmware default, else
   * 100000-999999. Takes effect after the next boot. Local serial write.
   */
  async setBlePin(pin: number): Promise<void> {
    await this.requireCompanionFirmware('Setting the BLE PIN', null);
    if (!Number.isInteger(pin) || (pin !== 0 && (pin < 100000 || pin > 999999))) {
      throw new MeshCoreDeviceCommandError('INVALID_PIN', 'BLE PIN must be 0 or 100000-999999');
    }
    const response = await this.sendBridgeCommand('set_device_pin', { pin });
    if (!response.success) {
      throw new MeshCoreDeviceCommandError('COMMAND_FAILED', response.error || 'The radio did not accept the PIN');
    }
  }

  /** The Bluetooth PIN from DeviceInfo (v3+), or null when the radio does not report it. */
  async getBlePin(): Promise<number | null> {
    await this.requireCompanionFirmware('Reading the BLE PIN', null);
    const info = await this.deviceQuery();
    if (info) this.applyDeviceInfo(info);
    return typeof info?.blePin === 'number' ? info.blePin : null;
  }

  /**
   * Set the extra direct ACK count (0..1 enforced by the route). Firmware code
   * >= 7, and the radio is read back: firmware 1.7.3 accepts the frame but
   * ignores the byte, so a mismatch is `MULTI_ACKS_UNSUPPORTED`.
   */
  async setMultiAcks(value: number): Promise<number> {
    await this.requireCompanionFirmware('Multi-ACKs', MeshCoreManager.COMPANION_CMD_FIRMWARE_MIN);
    const response = await this.sendBridgeCommand('set_multi_acks', { value });
    if (!response.success) {
      throw new MeshCoreDeviceCommandError('COMMAND_FAILED', response.error || 'The radio did not accept the setting');
    }
    const readback = response.data?.multi_acks;
    if (typeof readback !== 'number') {
      // No readback at all (SelfInfo timed out or a busy radio) is not proof of
      // old firmware; report it as a failed command the user can retry.
      logger.warn(`[MeshCore:${this.sourceId}] multi-ACKs readback missing; cannot confirm the setting`);
      throw new MeshCoreDeviceCommandError('COMMAND_FAILED', 'The radio did not report its settings back; try again');
    }
    if (readback !== value) {
      throw new MeshCoreDeviceCommandError(
        'MULTI_ACKS_UNSUPPORTED',
        'The radio did not keep the multi-ACKs value; its firmware is too old (needs companion-v1.7.4 or newer)',
      );
    }
    if (this.localNode) this.localNode.multiAcks = readback;
    return readback;
  }

  // ============ Device-config backup (P16 #6285) ============

  /**
   * Read everything a Companion backup holds. Local serial reads only; never
   * touches the private key or the contact table, and logs no values.
   */
  async readBackupSnapshot(): Promise<MeshCoreBackupSnapshot> {
    await this.requireCompanionFirmware('Backing up the radio', null);
    await this.refreshLocalNode();
    const info = await this.deviceQuery();
    if (info) this.applyDeviceInfo(info);
    const node = this.localNode;
    if (!node) {
      throw new MeshCoreDeviceCommandError('COMMAND_FAILED', 'The radio did not report its settings; try again');
    }
    const channels = (await this.listChannels()).filter((ch) => isConfiguredMeshCoreChannel(ch));
    const dbChannels = await databaseService.channels.getAllChannels(this.sourceId);
    const scopeByIdx = new Map<number, string | null>(
      dbChannels.map((c: { id: number; scope?: string | null }) => [Number(c.id), c.scope ?? null]),
    );
    const autoRes = await this.getAutoAddConfig();
    const tm = (m?: TelemetryMode): number | undefined =>
      m === 'never' ? 0 : m === 'device' ? 1 : m === 'always' ? 2 : undefined;
    const hasRadio = [node.radioFreq, node.radioBw, node.radioSf, node.radioCr].every((v) => typeof v === 'number');
    return {
      publicKey: node.publicKey,
      name: node.name,
      model: node.model,
      firmwareVer: node.firmwareVer,
      firmwareBuild: node.firmwareBuild,
      maxChannels: node.maxChannels,
      radio: hasRadio
        ? { freq: node.radioFreq!, bw: node.radioBw!, sf: node.radioSf!, cr: node.radioCr! }
        : null,
      txPower: node.txPower,
      maxTxPower: node.maxTxPower,
      latitude: node.latitude,
      longitude: node.longitude,
      otherParams: {
        manualAddContactsRaw: node.manualAddContacts,
        telemetryModeBase: tm(node.telemetryModeBase),
        telemetryModeLoc: tm(node.telemetryModeLoc),
        telemetryModeEnv: tm(node.telemetryModeEnv),
        advLocPolicy: node.advLocPolicy,
        multiAcks: node.multiAcks,
      },
      autoAdd: autoRes.ok && autoRes.config.supported ? autoRes.config : null,
      blePin: typeof info?.blePin === 'number' ? info.blePin : null,
      channels: channels.map((ch) => ({
        idx: ch.channelIdx,
        name: ch.name,
        secretHex: ch.secretHex,
        scope: scopeByIdx.get(ch.channelIdx) ?? null,
      })),
      settings: {
        defaultScope: await this.getDefaultScope(),
        defaultPathHashSize: await this.getDefaultPathHashSize(),
        respondToDiscovery: await this.getRespondToDiscovery(),
      },
    };
  }

  /**
   * Write the raw SetOtherParams frame (restore only): `manualAddContactsRaw`
   * goes out verbatim, high bits included. The 5th byte (multi_acks) is sent
   * only when `multiAcks` is given (0 or 1; firmware code >= 7), and read back.
   * Local serial write, no RF.
   */
  async setOtherParamsRaw(p: {
    manualAddContactsRaw: number;
    telemetryModeBase: number;
    telemetryModeLoc: number;
    telemetryModeEnv: number;
    advLocPolicy: number;
    multiAcks?: number;
  }): Promise<{ multiAcks: number | null }> {
    await this.requireCompanionFirmware(
      'Restoring other parameters',
      p.multiAcks !== undefined ? MeshCoreManager.COMPANION_CMD_FIRMWARE_MIN : null,
    );
    const response = await this.sendBridgeCommand('set_other_params_raw', p);
    if (!response.success) {
      throw new MeshCoreDeviceCommandError('COMMAND_FAILED', response.error || 'The radio did not accept the settings');
    }
    const readback = typeof response.data?.multi_acks === 'number' ? response.data.multi_acks : null;
    if (this.localNode) {
      this.localNode.manualAddContacts = p.manualAddContactsRaw & 0xff;
      this.localNode.advLocPolicy = p.advLocPolicy;
      if (readback !== null) this.localNode.multiAcks = readback;
    }
    return { multiAcks: readback };
  }

  /**
   * Restore channel slots from a backup. Holds the reorder lock (so sends and
   * other channel writes wait), writes each slot with a verified write, then
   * runs ONE mirror sync and persists scopes. Slot 0 (reserved) and slots at or
   * beyond the radio's capacity are skipped and reported; slots not in
   * `slots` are never touched. Local serial writes, no RF.
   */
  async restoreChannels(slots: MeshCoreRestoreChannelSlot[]): Promise<MeshCoreRestoreChannelsResult> {
    await this.requireCompanionFirmware('Restoring channels', null);
    this.assertNoChannelReorder('restoreChannels');
    let max = this.localNode?.maxChannels;
    if (max === undefined) {
      const info = await this.deviceQuery();
      if (info) this.applyDeviceInfo(info);
      max = this.localNode?.maxChannels;
    }

    const result: MeshCoreRestoreChannelsResult = { written: [], skipped: [], failed: [] };
    let resolveDone!: (r: ChannelReorderResult) => void;
    const done = new Promise<ChannelReorderResult>((resolve) => { resolveDone = resolve; });
    this.channelReorder = { original: [], believed: [], done };
    try {
      for (const slot of [...slots].sort((a, b) => a.idx - b.idx)) {
        if (!Number.isInteger(slot.idx) || slot.idx < 0) {
          result.skipped.push({ idx: slot.idx, reason: 'invalid slot number' });
        } else if (slot.idx === 0) {
          result.skipped.push({ idx: 0, reason: 'slot 0 is reserved' });
        } else if (max !== undefined && slot.idx >= max) {
          result.skipped.push({ idx: slot.idx, reason: `the radio has ${max} slots` });
        } else if (!/^[0-9a-f]{32}$/i.test(slot.secretHex)) {
          result.failed.push({ idx: slot.idx, error: 'the channel key is not 16 bytes of hex' });
        } else {
          let lastError = '';
          let ok = false;
          for (let attempt = 0; attempt <= MeshCoreManager.CHANNEL_WRITE_RETRIES && !ok; attempt++) {
            let res: BridgeResponse;
            try {
              res = await this.sendBridgeCommand(
                'set_channel_verified',
                { idx: slot.idx, name: slot.name, secret_hex: slot.secretHex.toLowerCase(), timeout_ms: MeshCoreManager.CHANNEL_WRITE_TIMEOUT_MS },
                MeshCoreManager.CHANNEL_WRITE_TIMEOUT_MS + 5_000,
              );
            } catch (err) {
              res = { id: '', success: false, error: (err as Error).message };
            }
            const data = res.data as { verified?: boolean } | undefined;
            if (res.success && data?.verified) ok = true;
            else lastError = res.success ? 'the slot did not read back as written' : res.error || 'no response';
          }
          if (ok) result.written.push(slot.idx);
          else result.failed.push({ idx: slot.idx, error: lastError });
        }
      }
    } finally {
      resolveDone({ status: 'unchanged' });
      this.channelReorder = null;
    }

    if (result.written.length > 0) {
      await this.syncChannelsFromDevice().catch((err) => {
        logger.warn(`[MeshCore:${this.sourceId}] post-restore channel sync failed: ${(err as Error).message}`);
      });
      for (const slot of slots) {
        if (slot.scope !== undefined && result.written.includes(slot.idx)) {
          await databaseService.channels.updateChannelScope(slot.idx, (slot.scope || '').trim() || null, this.sourceId);
        }
      }
      this.activeFloodScope = undefined;
      void this.refreshKnownScopes();
    }
    return result;
  }

  /**
   * Factory reset (CMD_FACTORY_RESET): wipes identity, prefs, channels and
   * contacts on the radio, then it reboots. Success = frame sent (the radio
   * may close serial before it answers). Afterwards the stored device key is
   * dropped and the identity tracker is told the next key change is expected.
   */
  async factoryReset(): Promise<void> {
    await this.requireCompanionFirmware('Factory reset', MeshCoreManager.COMPANION_CMD_FIRMWARE_MIN);
    const response = await this.sendBridgeCommand('factory_reset', {});
    if (!response.success) {
      throw new MeshCoreDeviceCommandError('COMMAND_FAILED', response.error || 'The radio did not accept the reset');
    }
    meshcoreOwnIdentityTracker.expectChange(this.sourceId, { reason: 'factory_reset' });
    try {
      await databaseService.meshcoreSourcePkiKeys.deleteBySourceId(this.sourceId);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] could not drop the stored device key after reset (it is replaced on the next key capture): ${(err as Error).message}`);
    }
    logger.warn(`[MeshCore:${this.sourceId}] Factory reset sent to the radio`);
  }

  // ============ Mesh-op throttle primitive ============

  /**
   * Timestamp (ms) of the last outbound RF op the manager is aware of.
   * Returns 0 if nothing has been recorded yet. Read by the
   * remote-telemetry scheduler before issuing a new request so two
   * scheduled-ops on the same source can't stomp each other.
   */
  getLastMeshTxAt(): number {
    return this.lastMeshTxAt;
  }

  /**
   * Stamp the manager as having just emitted an RF op. Callers that
   * transmit on the air via this manager (today: only the
   * remote-telemetry scheduler) MUST invoke this so the next scheduled
   * op honours the global minimum interval.
   */
  recordMeshTx(when: number = Date.now()): void {
    this.lastMeshTxAt = when;
  }

  /**
   * Per-source queue of manual actions waiting for the next mesh-TX slot
   * (#6493). In memory on purpose; the floor above is unchanged.
   */
  private readonly manualTxQueue = new ManualMeshTxQueue(this);

  /** Wait for the next slot and take it ahead of schedulers; stamps the floor on grant. */
  waitForManualMeshTxSlot(o: ManualMeshTxRequest): Promise<ManualMeshTxResult> {
    return this.manualTxQueue.waitForSlot(o);
  }

  /** True while a manual request waits; schedulers and auto-ping skip their tick. */
  hasManualMeshReservation(): boolean {
    return this.manualTxQueue.isHeld();
  }

  /**
   * Atomic claim for schedulers and pager pages 2+: false while a reservation
   * is held or the floor is closed, otherwise stamps the floor.
   */
  tryClaimMeshTxSlot(now: number = Date.now(), floorMs: number = MESH_TX_FLOOR_MS): boolean {
    return this.manualTxQueue.tryClaim(now, floorMs);
  }

  getManualMeshTxStatus(ownerKey: string, requestId: string): ManualMeshTxStatus | null {
    return this.manualTxQueue.status(ownerKey, requestId);
  }

  // ============ Remote-node telemetry (companion only, RF) ============
  //
  // `requestRemoteTelemetry` puts a binary req-telemetry packet on the
  // air via the locally-connected companion node. The Node-side scheduler
  // is responsible for enforcing the cross-call 60s minimum.

  /**
   * Send a binary telemetry request to a remote node and wait for the
   * LPP-decoded response. Returns null on timeout / error / repeater.
   * The caller is responsible for honouring the global 60s throttle —
   * this method does NOT consult `lastMeshTxAt`. It bumps the field on
   * success so subsequent scheduled ops see it.
   */
  async requestRemoteTelemetry(
    publicKey: string,
    timeoutSecs?: number,
  ): Promise<MeshCoreTelemetryRecord[] | null> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    if (!this.connected) return null;
    if (!publicKey) return null;

    this.requireTransmit();

    try {
      const params: Record<string, unknown> = { public_key: publicKey };
      if (typeof timeoutSecs === 'number' && Number.isFinite(timeoutSecs) && timeoutSecs > 0) {
        params.timeout = timeoutSecs;
      }
      // request_telemetry can wait several seconds on the air; widen the
      // command timeout so a slow node doesn't trip the default 30s ceiling
      // on a back-to-back retry. It floods when the path is unknown, so it
      // carries the default scope (#3667).
      const response = await this.sendWithDefaultScope(() => this.sendBridgeCommand('request_telemetry', params, 45_000));
      if (!response.success) {
        // This is the LPP (environment telemetry) path specifically — name it
        // so operators don't confuse it with the separate status/stats request
        // that runs alongside it for repeater-like targets (#3676). An LPP
        // timeout here is common and non-fatal; the status path is unaffected.
        logger.warn(
          `[MeshCore:${this.sourceId}] requestRemoteTelemetry (LPP) (${publicKey.substring(0, 16)}…) failed: ${response.error}`,
        );
        return null;
      }
      this.recordMeshTx();
      const data = response.data;
      const records = Array.isArray(data?.records) ? (data.records as MeshCoreTelemetryRecord[]) : [];
      return records;
    } catch (error) {
      logger.warn(
        `[MeshCore:${this.sourceId}] requestRemoteTelemetry (LPP) (${publicKey.substring(0, 16)}…) threw:`,
        error,
      );
      return null;
    }
  }

  // ============ Telemetry subscriptions (MeshCore v1.19, #6695) ============
  //
  // Callers own the 60 s mesh-TX floor (the subscription service claims a slot
  // before calling); these methods only send.

  /**
   * Send REQ_TYPE_SUBSCRIBE. `request` is the body from buildSubscribeRequest().
   * Returns the raw reply bytes (after the tag), or null on timeout / error.
   */
  async subscribeTelemetry(publicKey: string, pushTag: number, request: number[]): Promise<number[] | null> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected || !publicKey) return null;
    this.requireTransmit();
    try {
      // Floods carry the default scope (#3667); the node uses the request's
      // scope for any flooded push.
      const response = await this.sendWithDefaultScope(() =>
        this.sendBridgeCommand('telemetry_subscribe', { public_key: publicKey, push_tag: pushTag, request }, 45_000),
      );
      this.recordMeshTx();
      if (!response.success) {
        logger.warn(`[MeshCore:${this.sourceId}] telemetry subscribe (${publicKey.substring(0, 16)}…) failed: ${response.error}`);
        return null;
      }
      const reply = response.data?.reply;
      return Array.isArray(reply) ? (reply as number[]) : null;
    } catch (error) {
      if (error instanceof TxDisabledError) throw error;
      logger.warn(`[MeshCore:${this.sourceId}] telemetry subscribe (${publicKey.substring(0, 16)}…) threw:`, error);
      return null;
    }
  }

  /** Send REQ_TYPE_UNSUBSCRIBE. Best effort; true when the node replied. */
  async unsubscribeTelemetry(publicKey: string): Promise<boolean> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION || !this.connected || !publicKey) return false;
    this.requireTransmit();
    try {
      const response = await this.sendWithDefaultScope(() =>
        this.sendBridgeCommand('telemetry_unsubscribe', { public_key: publicKey }, 45_000),
      );
      this.recordMeshTx();
      return response.success;
    } catch (error) {
      if (error instanceof TxDisabledError) throw error;
      logger.debug(`[MeshCore:${this.sourceId}] telemetry unsubscribe (${publicKey.substring(0, 16)}…) threw:`, error);
      return false;
    }
  }

  /** Tell the backend which push tags are ours. Local only; skipped when unchanged. */
  private syncedPushTags: string | null = null;
  async syncTelemetryPushTags(tags: number[]): Promise<void> {
    if (!this.connected) {
      this.syncedPushTags = null;
      return;
    }
    const key = [...tags].sort((a, b) => a - b).join(',');
    if (key === this.syncedPushTags) return;
    const response = await this.sendBridgeCommand('set_telemetry_push_tags', { tags }, 5_000);
    if (response.success) this.syncedPushTags = key;
  }

  /**
   * Like {@link requestRemoteTelemetry} but returns the RAW Cayenne-LPP bytes
   * from the remote's response instead of decoded records (issue #3904). The
   * Virtual Node relays these verbatim in a TelemetryResponse(0x8B) push so the
   * connecting app decodes them itself. Returns null on failure/timeout.
   */
  async requestRemoteTelemetryRaw(publicKey: string): Promise<Buffer | null> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    if (!this.connected) return null;
    if (!publicKey) return null;
    this.requireTransmit();
    try {
      const response = await this.sendWithDefaultScope(() =>
        this.sendBridgeCommand('request_telemetry', { public_key: publicKey }, 45_000),
      );
      if (!response.success) {
        logger.warn(
          `[MeshCore:${this.sourceId}] requestRemoteTelemetryRaw (${publicKey.substring(0, 16)}…) failed: ${response.error}`,
        );
        return null;
      }
      this.recordMeshTx();
      const raw = response.data?.raw;
      if (!Array.isArray(raw)) return null;
      return Buffer.from(raw as number[]);
    } catch (error) {
      logger.warn(
        `[MeshCore:${this.sourceId}] requestRemoteTelemetryRaw (${publicKey.substring(0, 16)}…) threw:`,
        error,
      );
      return null;
    }
  }

  // ============ Local-node stats (no RF) ============
  //
  // These hit the locally-attached node and never transmit on the air.
  // Companion: companion-protocol GetStats / GetDeviceTime over USB/BLE/TCP.
  // Repeater (#5533): the serial CLI verbs `stats-core`, `stats-radio`,
  // `stats-packets` and `clock`. The firmware only accepts the `stats-*` verbs
  // from the serial console (sender_timestamp == 0, CommonCLI.cpp:437-442), and
  // all four just format local counters into the reply: zero airtime. They go
  // through `sendRepeaterCommand`, so they queue behind any console command
  // instead of interleaving with it.
  // Safe to poll on a fixed interval. Returns null if the device type has no
  // such stats, not connected, or the read fails.

  /**
   * One read-only serial CLI stats read for a Repeater source (#5533).
   * Fails soft: a busy link, a timeout, a closed port or an old firmware's
   * `Unknown command` all return null and log at debug, so a flaky link does
   * not print a warning every poll.
   */
  private async readRepeaterStat<T>(
    command: string,
    parse: (reply: string) => T | null,
    opts: { timeoutMs?: number; probe?: boolean } = {},
  ): Promise<T | null> {
    if (!this.connected) return null;
    try {
      const reply = await this.sendRepeaterCommand(command, opts.timeoutMs ?? REPEATER_STATS_TIMEOUT_MS, {
        idleGapMs: REPEATER_STATS_IDLE_GAP_MS,
        probe: opts.probe,
      });
      const parsed = parse(reply);
      if (parsed === null) {
        logger.debug(`[MeshCore:${this.sourceId}] repeater '${command}': no usable reply (${safeJson(reply)})`);
      }
      return parsed;
    } catch (error) {
      logger.debug(`[MeshCore:${this.sourceId}] repeater '${command}' failed: ${(error as Error).message}`);
      return null;
    }
  }

  async getStatsCore(): Promise<MeshCoreStatsCore | null> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      return this.readRepeaterStat('stats-core', parseRepeaterStatsCore);
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    try {
      const response = await this.sendBridgeCommand('get_stats', { type: 'core' });
      if (!response.success || !response.data) return null;
      return mapStatsCore(response.data);
    } catch (error) {
      logger.warn(`[MeshCore:${this.sourceId}] getStatsCore failed:`, error);
      return null;
    }
  }

  async getStatsRadio(): Promise<MeshCoreStatsRadio | null> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      return this.readRepeaterStat('stats-radio', parseRepeaterStatsRadio);
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    try {
      const response = await this.sendBridgeCommand('get_stats', { type: 'radio' });
      if (!response.success || !response.data) return null;
      return mapStatsRadio(response.data);
    } catch (error) {
      logger.warn(`[MeshCore:${this.sourceId}] getStatsRadio failed:`, error);
      return null;
    }
  }

  async getStatsPackets(): Promise<MeshCoreStatsPackets | null> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      return this.readRepeaterStat('stats-packets', parseRepeaterStatsPackets);
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    try {
      const response = await this.sendBridgeCommand('get_stats', { type: 'packets' });
      if (!response.success || !response.data) return null;
      return mapStatsPackets(response.data);
    } catch (error) {
      logger.warn(`[MeshCore:${this.sourceId}] getStatsPackets failed:`, error);
      return null;
    }
  }

  /**
   * Read the RTC on the locally-connected node (Unix seconds). On a Repeater
   * the `clock` reply has minute resolution: see getDeviceTimeResolutionSecs.
   */
  async getDeviceTime(): Promise<number | null> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      return this.readRepeaterStat('clock', parseRepeaterClockReply);
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    try {
      const response = await this.sendBridgeCommand('get_device_time', {});
      if (!response.success || !response.data) return null;
      const t = response.data.time;
      return typeof t === 'number' ? t : null;
    } catch (error) {
      logger.warn(`[MeshCore:${this.sourceId}] getDeviceTime failed:`, error);
      return null;
    }
  }

  /**
   * Resolution of `getDeviceTime()` in seconds: 60 on a Repeater (the `clock`
   * reply prints HH:MM only), 1 otherwise. The telemetry poller uses it so a
   * truncated minute does not read as up to 59 s of RTC drift.
   */
  getDeviceTimeResolutionSecs(): number {
    return this.deviceType === MeshCoreDeviceType.REPEATER ? REPEATER_CLOCK_RESOLUTION_SECS : 1;
  }

  /** True when this source is a directly-attached Repeater on the serial CLI. */
  isRepeaterSource(): boolean {
    return this.deviceType === MeshCoreDeviceType.REPEATER;
  }

  /**
   * The key local-node telemetry rows are filed under (#5533). A Companion
   * uses its own public key. A Repeater's `localNode.publicKey` is the
   * `'repeater'` placeholder, so it uses the real key from `get public.key`,
   * or null until that has been read.
   */
  getLocalTelemetryNodeId(): string | null {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) return this.repeaterPublicKey;
    return this.localNode?.publicKey || null;
  }

  /**
   * Stamp DeviceQuery output onto the in-memory localNode. The poller calls
   * this after a successful `deviceQuery()` so consumers of `getLocalNode()`
   * (status endpoint, snapshot endpoint, Info page) immediately see firmware
   * version, build date, and model alongside SelfInfo.
   */
  applyDeviceInfo(info: MeshCoreDeviceInfo): void {
    if (!this.localNode) return;
    if (info.firmwareVer !== undefined) this.localNode.firmwareVer = info.firmwareVer;
    if (info.firmwareBuild !== undefined) this.localNode.firmwareBuild = info.firmwareBuild;
    if (info.model !== undefined) this.localNode.model = info.model;
    if (info.ver !== undefined) this.localNode.ver = info.ver;
    if (info.maxContacts !== undefined) this.localNode.maxContacts = info.maxContacts;
    if (info.maxChannels !== undefined) this.localNode.maxChannels = info.maxChannels;
    dataEventEmitter.emitMeshCoreLocalNodeUpdated(this.localNode, this.sourceId);
  }

  /** DeviceQuery → DeviceInfo (firmware version, build date, model, etc). */
  async deviceQuery(): Promise<MeshCoreDeviceInfo | null> {
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      // #5533: the serial CLI `ver` / `board` verbs (CommonCLI.cpp:272-275).
      // Local reads, no RF. Only ver/build/model exist; the companion-only
      // fields (firmwareVer byte, maxContacts, ...) stay undefined.
      const ver = await this.readRepeaterStat('ver', parseRepeaterVerReply);
      const model = await this.readRepeaterStat('board', parseRepeaterBoardReply);
      if (!ver && !model) return null;
      return {
        ver: ver?.ver,
        firmwareBuild: ver?.firmwareBuild,
        model: model ?? undefined,
      };
    }
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return null;
    try {
      const response = await this.sendBridgeCommand('device_query', {});
      if (!response.success || !response.data) return null;
      const d = response.data;
      // Wire vocabulary uses "fw ver" (with a space) for the version byte.
      const fwVerRaw = d['fw ver'] ?? d.fw_ver;
      return {
        firmwareVer: typeof fwVerRaw === 'number' ? fwVerRaw : undefined,
        firmwareBuild: typeof d.fw_build === 'string' ? d.fw_build : undefined,
        model: typeof d.model === 'string' ? d.model : undefined,
        ver: typeof d.ver === 'string' ? d.ver : undefined,
        maxContacts: typeof d.max_contacts === 'number' ? d.max_contacts : undefined,
        maxChannels: typeof d.max_channels === 'number' ? d.max_channels : undefined,
        blePin: typeof d.ble_pin === 'number' ? d.ble_pin : undefined,
        repeat: typeof d.repeat === 'boolean' ? d.repeat : undefined,
        pathHashMode: typeof d.path_hash_mode === 'number' ? d.path_hash_mode : undefined,
      };
    } catch (error) {
      logger.warn(`[MeshCore:${this.sourceId}] deviceQuery failed:`, error);
      return null;
    }
  }

  // ============ Getters ============

  getConnectionStatus(): { connected: boolean; deviceType: MeshCoreDeviceType; config: MeshCoreConfig | null } {
    return {
      connected: this.connected,
      deviceType: this.deviceType,
      config: this.config,
    };
  }

  /**
   * Source-registry-compatible status snapshot. Satisfies ISourceManager.getStatus().
   * The optional `sourceName` arg lets narrowed callers pass the live name from DB
   * (e.g. the /status route). When omitted, the stored this.sourceName is used so
   * aggregate getAllStatuses() calls return a meaningful name.
   */
  getStatus(sourceName?: string): MeshCoreSourceStatus {
    const observer = this.observerPublisher?.getStatus();
    return {
      sourceId: this.sourceId,
      sourceName: sourceName ?? this.sourceName,
      sourceType: 'meshcore',
      connected: this.connected,
      ...(observer ? { observer } : {}),
    };
  }

  /**
   * ISourceManager contract. MeshCore nodes have no meshtastic-style nodeNum,
   * so this returns null rather than fabricate a value. Meshcore-specific code
   * should use getLocalNode() directly on the narrowed MeshCoreManager.
   */
  getLocalNodeInfo(): null {
    return null;
  }

  getLocalNode(): MeshCoreNode | null {
    return this.localNode;
  }

  /** What the attached device is (companion, repeater, room server); UNKNOWN until detected. */
  getDeviceType(): MeshCoreDeviceType {
    return this.deviceType;
  }

  getContacts(): MeshCoreContact[] {
    return Array.from(this.contacts.values());
  }

  /**
   * The contact list the client views read (snapshot, `GET /contacts`): the
   * Nodes map, Node Details and the DM sidebar all look a node up here.
   *
   * A Companion answers from its in-memory map. A Repeater has no contact
   * table and never fills that map, so its list is built from the durable
   * `meshcore_nodes` rows its advert ingest and neighbours poll write.
   * Without this the Nodes list (which reads the rows) showed nodes that
   * Node Details and the map could not find (#5632).
   */
  async getContactsForView(): Promise<MeshCoreContact[]> {
    if (!this.keepsNoContactTable()) return this.getContacts();
    try {
      const self = this.repeaterPublicKey?.toLowerCase();
      const rows = await databaseService.meshcore.getNodesBySource(this.sourceId);
      return rows
        .filter((n) => !n.isLocalNode && n.publicKey.toLowerCase() !== self)
        .map(contactFromNodeRow);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] getContactsForView: DB read failed: ${(err as Error).message}`);
      return this.getContacts();
    }
  }

  /** A Repeater source, connected or not (`deviceType` resets on disconnect). */
  private keepsNoContactTable(): boolean {
    return this.deviceType === MeshCoreDeviceType.REPEATER
      || (this.config?.connectionType === ConnectionType.SERIAL && this.config?.firmwareType === 'repeater');
  }

  /**
   * Look up a single in-memory contact by full public key. Returns
   * `undefined` if the contact hasn't been seen yet on this connection.
   * Used by routes that need the contact's advType/advName at config
   * time (e.g. telemetry-config seed) so they can backfill the SQL row.
   */
  getContact(publicKey: string): MeshCoreContact | undefined {
    return this.contacts.get(publicKey);
  }

  /**
   * Full node list for this source: durable per-source `meshcore_nodes` rows
   * merged with the live in-memory contact map and the live local node.
   *
   * The DB rows are the base so the list reflects every known node even when
   * `this.contacts` is transiently empty (e.g. right after a reconnect, before
   * `refreshContacts` has refilled it) — previously this returned only the
   * in-memory map, so a momentarily-empty map collapsed the UI to a single
   * node. In-memory contacts overlay the DB rows since they carry the freshest
   * rssi/snr/position; DB-only fields (battery, uptime, radio) are preserved.
   */
  async getAllNodes(): Promise<MeshCoreNode[]> {
    const byKey = new Map<string, MeshCoreNode>();

    try {
      const dbNodes = await databaseService.meshcore.getNodesBySource(this.sourceId);
      for (const n of dbNodes) {
        // The local node's row is intentionally NOT skipped here (even though
        // it's re-added "live" below) — it needs to land in `byKey` so the
        // merge below can pull its DB-only fields (batteryMv, uptimeSecs)
        // forward. It's deduped via the `byKey.delete()` call after the
        // merge, not by exclusion here. Excluding it here previously made
        // the merge a no-op once isLocalNode started being persisted (#3884).
        byKey.set(n.publicKey, {
          publicKey: n.publicKey,
          name: n.name || 'Unknown',
          advType: (n.advType ?? MeshCoreDeviceType.UNKNOWN) as MeshCoreDeviceType,
          // A drifted value stored before #5339 would pin this node at the top
          // (or bottom) of Last Heard sort and dodge the max-age filter.
          lastHeard: plausibleMeshCoreTimeMsOrUndefined(n.lastHeard),
          firstHeard: plausibleMeshCoreTimeMsOrUndefined(n.firstHeard),
          rssi: n.rssi ?? undefined,
          snr: n.snr ?? undefined,
          latitude: n.latitude ?? undefined,
          longitude: n.longitude ?? undefined,
          // #5578: the durable row is the truth for both map-filter fields.
          positionSource: n.positionSource ?? undefined,
          lastAdvertHadPosition: n.lastAdvertHadPosition ?? undefined,
          advertSignatureVerified: n.advertSignatureVerified ?? null,
          clockOffsetSeconds: n.isTimeOffsetIssue ? (n.timeOffsetSeconds ?? null) : null,
          batteryMv: n.batteryMv ?? undefined,
          uptimeSecs: n.uptimeSecs ?? undefined,
          txPower: n.txPower ?? undefined,
          maxTxPower: n.maxTxPower ?? undefined,
          radioFreq: n.radioFreq ?? undefined,
          radioBw: n.radioBw ?? undefined,
          radioSf: n.radioSf ?? undefined,
          radioCr: n.radioCr ?? undefined,
          isFavorite: n.isFavorite ?? false,
          repeaterNeighborAt: n.repeaterNeighborAt ?? undefined,
          pathLen: n.pathLen ?? undefined,
        });
      }
    } catch (err) {
      logger.warn(
        `[MeshCore:${this.sourceId}] getAllNodes: DB read failed, falling back to in-memory contacts: ${(err as Error).message}`,
      );
    }

    // Overlay live in-memory contacts (freshest rssi/snr/position), merging
    // over any persisted row so DB-only fields aren't lost.
    for (const contact of this.contacts.values()) {
      const base = byKey.get(contact.publicKey);
      byKey.set(contact.publicKey, {
        ...base,
        publicKey: contact.publicKey,
        name: contact.advName || contact.name || base?.name || 'Unknown',
        advType: (contact.advType ?? base?.advType ?? MeshCoreDeviceType.UNKNOWN) as MeshCoreDeviceType,
        lastHeard: contact.lastSeen ?? base?.lastHeard,
        rssi: contact.rssi ?? base?.rssi,
        snr: contact.snr ?? base?.snr,
        latitude: contact.latitude ?? base?.latitude,
        longitude: contact.longitude ?? base?.longitude,
        // The live contact's route is fresher than the row; its null is the
        // firmware's OUT_PATH_UNKNOWN, so it clears rather than falls back.
        pathLen: contact.pathLen === undefined ? base?.pathLen : contact.pathLen ?? undefined,
      });
    }

    const nodes: MeshCoreNode[] = [];
    if (this.localNode) {
      // this.localNode comes from `get_self_info` (name/radio config only —
      // no battery/uptime), so merge it over the persisted DB row rather than
      // replacing it outright. Without this, the local node's batteryMv from
      // the telemetry poller was silently dropped every time it was
      // overlaid, leaving the companion's own battery permanently blank in
      // the UI even though it was correctly persisted (#3884).
      const persisted = byKey.get(this.localNode.publicKey);
      nodes.push(persisted ? { ...persisted, ...this.localNode } : this.localNode);
      byKey.delete(this.localNode.publicKey);
    }
    nodes.push(...byKey.values());

    // Final guard: never surface a bogus position (out-of-range junk like
    // lat 1853 / lng -1598, or a Null Island default) to the node list / map
    // bounds — no matter whether it came from a live in-memory contact or a
    // stale DB row an unguarded historical write left behind. A bad fix reads
    // as "no position" instead of blowing the map out to nothing (#3763
    // follow-up). The write path (repository upsertNode) keeps new garbage out
    // of the DB; this is the read-side backstop for anything already there.
    for (const n of nodes) {
      if (isBogusPosition(n.latitude ?? null, n.longitude ?? null)) {
        n.latitude = undefined;
        n.longitude = undefined;
      }
    }
    return nodes;
  }

  /**
   * Toggle the favorite flag for a node (issue #3588). Persists the local
   * `meshcore_nodes.isFavorite` column (which pins the node to the top of the
   * list) AND pushes the firmware favourite bit to the device, so a favourited
   * contact is protected from the companion's contact-table eviction (#4838).
   *
   * The device push is best-effort and companion-only: the local star still
   * works if the write fails (disconnected, repeater source, or the contact
   * isn't in the device table because it was never synced or was evicted).
   * MeshMonitor is the source of truth for favourites — `reconcileDeviceFavorites`
   * re-asserts local favourites onto the device and mirrors device-side
   * favourites back into the DB.
   */
  /**
   * Allow or stop a contact running CLI lines on this radio (ContactInfo.flags
   * 0x10, fw 1.18.0+, #5867). When allowed, the firmware runs that peer's
   * commands, including `reboot` and `set radio`, and answers over the air;
   * MeshMonitor sees none of it. Local serial write, so receive-only mode
   * does not block it. Throws rather than failing soft: a permission the user
   * thinks is set must be set.
   */
  async setContactRemoteCli(publicKey: string, allowed: boolean): Promise<{ flags: number }> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      throw new Error('Remote CLI permission needs a Companion source');
    }
    if (!this.connected) throw new Error('MeshCore source not connected');
    const key = publicKey.toLowerCase();
    if (!(await this.companionHasNativeCli())) {
      throw new Error('Remote CLI permission needs firmware 1.18.0 or later on this radio');
    }
    const response = await this.sendBridgeCommand('set_contact_remote_cli', { public_key: key, allowed });
    if (!response.success) throw new Error(response.error || 'set_contact_remote_cli failed');
    const flags = Number(response.data?.flags ?? 0);
    const contact = this.contacts.get(key);
    if (contact) {
      contact.flags = flags;
      dataEventEmitter.emitMeshCoreContactUpdated(contact, this.sourceId);
    }
    logger.info(`[MeshCore:${this.sourceId}] remote CLI ${allowed ? 'allowed' : 'revoked'} for ${key.substring(0, 16)}…`);
    return { flags };
  }

  async setNodeFavorite(publicKey: string, isFavorite: boolean): Promise<void> {
    await databaseService.meshcore.setNodeFavorite(this.sourceId, publicKey, isFavorite);
    await this.pushFavoriteToDevice(publicKey, isFavorite);
  }

  /**
   * Set/clear the firmware favourite bit (ContactInfo.flags bit 0) for a
   * contact via the `set_contact_favorite` bridge command. Companion-only and
   * best-effort — logs and returns false on any failure rather than throwing,
   * so callers persist the local favourite regardless. It is a local serial
   * write (no radio energy), so receive-only mode does not block it.
   */
  private async pushFavoriteToDevice(publicKey: string, isFavorite: boolean): Promise<boolean> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return false;
    if (!this.connected) return false;
    // A Companion is never in its own contact table; skip pushing self so
    // favouriting the local node locally does not trigger a spurious error.
    const lowerKey = publicKey.toLowerCase();
    const localKey = (this.localNode?.publicKey ?? '').toLowerCase();
    if (localKey && lowerKey === localKey) return false;
    if (!localKey) {
      // If `get_self_info` has not populated `this.localNode` yet, fall back
      // to the persisted `isLocalNode` flag when available.
      try {
        // Call it as a method: detached, it loses `this` and always throws.
        const repo = databaseService.meshcore;
        const persisted =
          (await repo.getNodeByPublicKeyAndSource(publicKey, this.sourceId))
          ?? (lowerKey !== publicKey ? await repo.getNodeByPublicKeyAndSource(lowerKey, this.sourceId) : null);
        if (persisted?.isLocalNode === true) return false;
      } catch {
        // Best-effort guard only; continue to device push on transient DB error.
      }
    }
    try {
      const response = await this.sendBridgeCommand('set_contact_favorite', {
        public_key: publicKey,
        favorite: isFavorite,
      });
      if (!response.success) {
        logger.warn(
          `[MeshCore:${this.sourceId}] set_contact_favorite failed for ${publicKey.substring(0, 16)}…: ${response.error}`,
        );
        return false;
      }
      // Keep the in-memory device-favourite mirror in step so the next
      // reconcile doesn't re-push a change we just made.
      const contact = this.contacts.get(publicKey) ?? this.contacts.get(lowerKey);
      if (contact) contact.deviceFavorite = isFavorite;
      return true;
    } catch (err) {
      logger.warn(
        `[MeshCore:${this.sourceId}] set_contact_favorite threw for ${publicKey.substring(0, 16)}…: ${(err as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Reconcile the firmware favourite bit with MeshMonitor's local favourites,
   * using `this.contacts` (freshly read device flags) and the persisted
   * `isFavorite` column. Two directions, both preserving the protective intent
   * of a favourite:
   *
   * - **Device → app (additive):** a contact favourited on the device/phone
   *   that MeshMonitor doesn't know about gets `isFavorite` set locally.
   * - **App → device (self-healing):** a local favourite the device is missing
   *   (e.g. a fresh advert re-added an evicted contact with `flags=0`) is
   *   re-pushed so eviction protection is restored. MeshMonitor favourites are
   *   authoritative; to remove one, un-favourite it in MeshMonitor.
   *
   * Companion-only and best-effort. Called from `refreshContacts` after the
   * device flags are loaded (so on connect it backfills existing favourites).
   * The app→device re-assertions are sent as a single `set_contacts_favorite`
   * batch so the device contact list is read once, not once per contact.
   */
  private async reconcileDeviceFavorites(): Promise<void> {
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) return;
    try {
      const dbNodes = await databaseService.meshcore.getNodesBySource(this.sourceId);
      const localKey = (this.localNode?.publicKey ?? '').toLowerCase();
      const localKeys = new Set(
        dbNodes.filter((n) => n.isLocalNode === true).map((n) => n.publicKey.toLowerCase()),
      );
      if (localKey) localKeys.add(localKey);
      // Additive set so duplicate case-variant DB rows cannot clobber `true`
      // with `false` (matches `getDeviceContactSyncStatus`).
      const appFavKeys = new Set(
        dbNodes.filter((n) => n.isFavorite === true).map((n) => n.publicKey.toLowerCase()),
      );
      const onDeviceKeys = new Set<string>();
      const toReassert: string[] = [];
      for (const contact of this.contacts.values()) {
        // Contacts explicitly marked off-device have no firmware record to
        // reconcile. Keep `undefined` eligible so contacts without an explicit
        // flag (e.g. unit fixtures or pre-#5349 rows) continue reconciling.
        if (contact.onDevice === false) continue;
        const lower = contact.publicKey.toLowerCase();
        // A Companion is never in its own contact table; ignore self even if
        // an echoed advert or fixture put it in `this.contacts`.
        if (localKeys.has(lower)) continue;
        onDeviceKeys.add(lower);
        const deviceFav = contact.deviceFavorite === true;
        const appFav = appFavKeys.has(lower);
        if (deviceFav === appFav) continue;
        if (deviceFav && !appFav) {
          // Device/phone has it favourited but MeshMonitor doesn't → adopt the
          // device state locally (additive). The reverse — app un-favourite vs
          // device still favourited — is NOT reconciled here; un-favouriting is
          // authoritative only through setNodeFavorite (see the class doc).
          // Write the DB directly (the device already holds the bit; no push).
          await databaseService.meshcore.setNodeFavorite(this.sourceId, contact.publicKey, true);
        } else {
          // App favourite the device is missing → re-assert it on the device.
          toReassert.push(contact.publicKey);
        }
      }
      // Locally-favourited nodes that aren't in the device contact table at all
      // (truly evicted and not yet re-adverted) can't have their firmware bit
      // set — there's no record to write. They regain protection once they
      // re-advert and re-enter this.contacts. Surface the gap so it's visible.
      // Exclude the local node itself (mirrors getDeviceContactSyncStatus): a
      // Companion is never in its own contact table.
      const evictedFavKeys = new Set<string>();
      for (const lower of appFavKeys) {
        if (localKeys.has(lower)) continue;
        if (!onDeviceKeys.has(lower)) evictedFavKeys.add(lower);
      }
      const evictedFavCount = evictedFavKeys.size;
      if (evictedFavCount > 0) {
        // With auto-add off the radio never stores a node it hears (#5502),
        // so "until they re-advert" would never happen: say why, and how to fix it.
        const manual = this.localNode?.manualAddContacts;
        const autoAddOff = typeof manual === 'number' && (manual & 0x01) === 0x01;
        logger.warn(
          autoAddOff
            ? `[MeshCore:${this.sourceId}] ${evictedFavCount} locally-favourited node(s) not in the device contact table. ` +
              `Auto-add contacts is OFF on this radio, so nodes heard via advert are not saved to it, and MeshMonitor ` +
              `cannot log in to or poll them. Turn auto-add on, or use "Push to radio" in MeshCore Settings.`
            : `[MeshCore:${this.sourceId}] ${evictedFavCount} locally-favourited node(s) not in the device contact table — eviction protection inactive until they re-advert (or use "Push to radio" in MeshCore Settings)`,
        );
      }
      if (toReassert.length > 0 && this.connected) {
        const response = await this.sendBridgeCommand('set_contacts_favorite', {
          favorites: toReassert.map((publicKey) => ({ public_key: publicKey, favorite: true })),
        });
        if (response.success) {
          // Only mark the mirror for contacts the device actually held. A
          // `missing` entry (evicted in the race between our get_contacts and
          // the batch) was NOT set, so leaving deviceFavorite=false lets the
          // next reconcile retry it rather than silently treating it as synced.
          const missing = new Set(
            (Array.isArray(response.data?.missing) ? response.data.missing : []).map((k: string) =>
              k.toLowerCase(),
            ),
          );
          for (const publicKey of toReassert) {
            if (missing.has(publicKey.toLowerCase())) continue;
            const contact = this.contacts.get(publicKey);
            if (contact) contact.deviceFavorite = true;
          }
        } else {
          logger.warn(
            `[MeshCore:${this.sourceId}] set_contacts_favorite (${toReassert.length}) failed: ${response.error}`,
          );
        }
      }
    } catch (err) {
      logger.warn(
        `[MeshCore:${this.sourceId}] reconcileDeviceFavorites failed: ${(err as Error).message}`,
      );
    }
  }

  getRecentMessages(limit: number = 50): MeshCoreMessage[] {
    return this.withAutoRetryFlag(this.messages.slice(-limit));
  }

  /**
   * Per-channel message backlog, queried straight from the DB so each channel
   * gets its own history independent of the shared in-memory pool and the
   * global recent-tail that {@link getRecentMessages} serves. Returns
   * oldest-first to match the ordering the message stream expects.
   *
   * `offset` pages further back into history (for infinite-scroll load-older).
   */
  async getChannelMessages(
    channelIdx: number,
    limit: number = 100,
    offset: number = 0,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<MeshCoreMessage[]> {
    const stored = await databaseService.meshcore.getChannelMessages(
      channelIdx,
      limit,
      this.sourceId,
      offset,
      keyAccess,
    );
    // Enrich outgoing channel messages with their heard-by repeater set (#3700)
    // in one batched query.
    const heardByMap = await databaseService.meshcore.getHeardRepeatersForMessages(
      stored.map(m => m.id),
      this.sourceId,
    );
    // DB returns newest-first; reverse to oldest-first for the UI.
    const mapped: MeshCoreMessage[] = stored.reverse().map(dbMsg => {
      const heard = heardByMap[dbMsg.id];
      const base = MeshCoreManager.dbRowToMessage(dbMsg);
      return heard && heard.length > 0
        ? { ...base, heardBy: heard.map(r => ({ hash: r.repeaterHash, name: r.repeaterName, snr: r.snr, hops: r.hops ?? null })) }
        : base;
    });
    return this.withAutoRetryFlag(await this.withResendInfo(mapped));
  }

  /**
   * Per-peer DM backlog (#6186), queried straight from the DB so a conversation
   * keeps its full history independent of the shared in-memory pool / global
   * recent-tail. Prefix-aware peer match (mirrors {@link getChannelMessages}).
   * Returns oldest-first; `offset` pages further back (infinite-scroll).
   */
  async getConversationMessages(
    publicKey: string,
    limit: number = 100,
    offset: number = 0,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<MeshCoreMessage[]> {
    const stored = await databaseService.meshcore.getConversationMessages(
      publicKey,
      limit,
      this.sourceId,
      offset,
      keyAccess,
    );
    const heardByMap = await databaseService.meshcore.getHeardRepeatersForMessages(
      stored.map(m => m.id),
      this.sourceId,
    );
    // DB returns newest-first; reverse to oldest-first for the UI.
    const mapped: MeshCoreMessage[] = stored.reverse().map(dbMsg => {
      const heard = heardByMap[dbMsg.id];
      const base = MeshCoreManager.dbRowToMessage(dbMsg);
      return heard && heard.length > 0
        ? { ...base, heardBy: heard.map(r => ({ hash: r.repeaterHash, name: r.repeaterName, snr: r.snr, hops: r.hops ?? null })) }
        : base;
    });
    return this.withAutoRetryFlag(await this.withResendInfo(mapped));
  }

  /**
   * Per-room post backlog (#6186), queried from the DB. Room posts keep
   * SENDER-time order (#5973): a room replays its backlog at login, so receipt
   * time is the login time. The DB returns timestamp-newest-first; this
   * reverses to oldest-first. `offset` pages further back.
   */
  async getRoomMessages(
    roomPublicKey: string,
    limit: number = 100,
    offset: number = 0,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<MeshCoreMessage[]> {
    const stored = await databaseService.meshcore.getRoomMessages(
      roomPublicKey,
      limit,
      this.sourceId,
      offset,
      keyAccess,
    );
    return stored.reverse().map(dbMsg => MeshCoreManager.dbRowToMessage(dbMsg));
  }

  /**
   * DM peers that have at least one stored message, with their latest DM time
   * (#6186). Resolves the non-self endpoint of each conversation (only the
   * manager knows the local node's key), so the DM thread list no longer
   * depends on the shared 100-message window.
   */
  async getDmPeers(): Promise<Array<{ publicKey: string; lastMessageAt: number }>> {
    const rows = await databaseService.meshcore.getDmConversationEndpoints(this.sourceId);
    const selfKey = this.localNode?.publicKey;
    const latest = new Map<string, number>();
    const note = (key: string | null | undefined, ts: number) => {
      if (!key || key.startsWith('channel-')) return;
      if (selfKey && MeshCoreManager.keysMatch(key, selfKey)) return;
      if (ts > (latest.get(key) ?? 0)) latest.set(key, ts);
    };
    for (const r of rows) {
      note(r.fromPublicKey, r.lastMessageAt);
      note(r.toPublicKey, r.lastMessageAt);
    }
    return Array.from(latest.entries()).map(([publicKey, lastMessageAt]) => ({ publicKey, lastMessageAt }));
  }

  /**
   * Per-room post counts + latest-post time (#6186), straight from the DB so
   * the room list no longer derives them from the 100-message window. Keyed by
   * the stored recipient key; the client maps each to its room prefix-aware.
   */
  async getRoomStats(): Promise<Array<{ roomPublicKey: string; count: number; latest: number; latestReceivedAt: number }>> {
    return databaseService.meshcore.getRoomStats(this.sourceId);
  }

  /**
   * Fold persisted resend history (#5512) into messages that can be resent
   * (those carrying a stored `senderTimestamp`): `resendCount` = user resends,
   * `lastResendAt` = latest resend of any kind. One batched query. Never
   * throws — on a DB hiccup the messages come back unchanged.
   */
  private async withResendInfo(messages: MeshCoreMessage[]): Promise<MeshCoreMessage[]> {
    // Only our own channel sends are resendable. Since #5759 received rows and
    // own DMs carry a senderTimestamp too; they must not be asked about.
    const ids = messages
      .filter(m =>
        (m.senderTimestamp != null || isChannelDatagramSend(m))
        && typeof m.toPublicKey === 'string'
        && m.toPublicKey.startsWith('channel-')
        && !m.fromPublicKey.startsWith('channel-')
        && !m.reactionEmoji)
      .map(m => m.id);
    if (ids.length === 0) return messages;
    try {
      const events = await databaseService.messageEvents.getEventsForMessages(this.sourceId, ids, 'retry');
      if (events.length === 0) return messages;
      const byId = new Map<string, Array<{ detail: string | null; timestamp: number }>>();
      for (const e of events) {
        const list = byId.get(e.messageId) ?? [];
        list.push(e);
        byId.set(e.messageId, list);
      }
      return messages.map(m => {
        const list = byId.get(m.id);
        if (!list) return m;
        const summary = MeshCoreManager.summarizeResends(list);
        return { ...m, resendCount: summary.resendCount, lastResendAt: summary.lastResendAt ?? undefined };
      });
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] resend-info read failed: ${(err as Error).message}`);
      return messages;
    }
  }

  /** Flag messages whose automated echo-miss retry (#3979) is still armed. */
  private withAutoRetryFlag(messages: MeshCoreMessage[]): MeshCoreMessage[] {
    if (this.pendingChannelRetries.size === 0) return messages;
    return messages.map(m => (this.pendingChannelRetries.has(m.id) ? { ...m, autoRetryPending: true } : m));
  }

  /**
   * Summarise a message's persisted `retry` events (#5512). Only rows whose
   * detail JSON carries `userInitiated: true` count toward the user cap; every
   * retry (user or the #3979 auto-retry) moves the cooldown clock.
   */
  static summarizeResends(
    events: Array<{ detail: string | null; timestamp: number }>,
  ): { resendCount: number; lastResendAt: number | null } {
    let resendCount = 0;
    let lastResendAt: number | null = null;
    for (const e of events) {
      const ts = Number(e.timestamp);
      if (Number.isFinite(ts) && (lastResendAt === null || ts > lastResendAt)) lastResendAt = ts;
      if (!e.detail) continue;
      try {
        // User resends (#5512) and Auto Resends (#6240) share one count; the
        // one-shot #3979 retry carries neither flag and is not counted.
        const parsed = JSON.parse(e.detail) as { userInitiated?: unknown; auto?: unknown };
        if (parsed && (parsed.userInitiated === true || parsed.auto === true)) resendCount++;
      } catch {
        // Malformed detail — a retry, but not one we can call user-initiated.
      }
    }
    return { resendCount, lastResendAt };
  }

  /**
   * Total persisted message count per channel index, for the channel-list
   * badges. Accurate per channel (not the capped in-memory pool), so quiet
   * channels don't read as empty next to a busy one.
   */
  async getChannelMessageCounts(channelIndices: number[], keyAccess?: MeshCoreKeyAccessFilter): Promise<Record<number, number>> {
    return databaseService.meshcore.getChannelMessageCounts(channelIndices, this.sourceId, keyAccess);
  }

  /**
   * Latest persisted message timestamp per channel index, for the channel-list
   * unread indicator (#3703). Channels with no messages are omitted.
   */
  async getChannelLatestTimestamps(channelIndices: number[], keyAccess?: MeshCoreKeyAccessFilter): Promise<Record<number, number>> {
    return databaseService.meshcore.getChannelLatestTimestamps(channelIndices, this.sourceId, keyAccess);
  }

  // ============ Message deletion / purge (#3981) ============
  //
  // Every path deletes from the DB scoped to THIS source, prunes the in-memory
  // pool (so getRecentMessages / the reconnect catch-up don't resurrect a
  // deleted row), and broadcasts a meshcore:messages:deleted event so every
  // connected client prunes its view immediately.

  /**
   * Two keys refer to the same MeshCore peer when either is a prefix of the
   * other — inbound DMs are stored under a pubkey *prefix* while outbound and
   * contacts use the full key. Mirrors the frontend `keysMatch`.
   */
  private static keysMatch(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return false;
    if (a === b) return true;
    return a.startsWith(b) || b.startsWith(a);
  }

  /** Delete the reactions that point at `targetIds` (#5759). Never throws; returns their ids. */
  private async deleteReactionsOf(targetIds: string[]): Promise<string[]> {
    try {
      return await databaseService.meshcore.deleteReactionsForTargets(targetIds, this.sourceId);
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] reaction cleanup failed: ${(err as Error).message}`);
      return [];
    }
  }

  /**
   * Delete a single stored message (#3981). Returns true if a row was deleted.
   */
  async deleteStoredMessage(id: string): Promise<boolean> {
    const deleted = await databaseService.meshcore.deleteMessageForSource(id, this.sourceId);
    if (deleted) {
      // A message takes its reactions with it (#5759).
      const gone = await this.deleteReactionsOf([id]);
      const all = new Set([id, ...gone]);
      this.messages = this.messages.filter(m => !all.has(m.id));
      invalidatePendingReactions(this.sourceId);
      dataEventEmitter.emitMeshCoreMessagesDeleted({ ids: [id, ...gone] }, this.sourceId);
    }
    return deleted;
  }

  /**
   * Clear a whole DM conversation with `publicKey` (#3981). Because inbound and
   * outbound rows key the peer differently (prefix vs full key), the id set is
   * resolved in JS with the same prefix match the frontend uses, then deleted
   * by id. Channel pseudo-messages and room posts are never swept up. Returns
   * the number of rows deleted.
   */
  async purgeConversation(publicKey: string): Promise<number> {
    const rows = await databaseService.meshcore.getMessageEndpointsForSource(this.sourceId);
    const selfKey = this.localNode?.publicKey;
    const ids = rows
      .filter(r => {
        if (r.messageType === 'room_post') return false;
        if (r.fromPublicKey.startsWith('channel-')) return false;
        if (r.toPublicKey && r.toPublicKey.startsWith('channel-')) return false;
        // A row belongs to this conversation when the peer appears on either
        // endpoint. When we know our own key, exclude it so a self-key match
        // doesn't drag in unrelated peers' rows.
        const fromPeer = !MeshCoreManager.keysMatch(r.fromPublicKey, selfKey)
          && MeshCoreManager.keysMatch(r.fromPublicKey, publicKey);
        const toPeer = !MeshCoreManager.keysMatch(r.toPublicKey, selfKey)
          && MeshCoreManager.keysMatch(r.toPublicKey, publicKey);
        return fromPeer || toPeer;
      })
      .map(r => r.id);
    if (ids.length === 0) return 0;
    const count = await databaseService.meshcore.deleteMessagesByIds(ids, this.sourceId);
    if (count > 0) {
      // Reactions to the removed rows go too (#5759). The conversation event
      // carries no ids, so the client prunes any left over via its own match.
      const gone = await this.deleteReactionsOf(ids);
      const deleted = new Set([...ids, ...gone]);
      this.messages = this.messages.filter(m => !deleted.has(m.id));
      invalidatePendingReactions(this.sourceId);
      dataEventEmitter.emitMeshCoreMessagesDeleted({ conversationPublicKey: publicKey }, this.sourceId);
    }
    return count;
  }

  /**
   * Clear every message on a channel index (#3981). Returns rows deleted.
   */
  async purgeChannelMessages(channelIdx: number): Promise<number> {
    const count = await databaseService.meshcore.deleteChannelMessagesForSource(channelIdx, this.sourceId);
    invalidatePendingReactions(this.sourceId);
    if (count > 0) {
      const key = `channel-${channelIdx}`;
      this.messages = this.messages.filter(m => {
        // Mirror channelWhereClause: synthetic channel key on either side, plus
        // the channel-0 legacy broadcast rows (no recipient, non-synthetic sender).
        if (m.fromPublicKey === key || m.toPublicKey === key) return false;
        if (channelIdx === 0 && !m.toPublicKey && !m.fromPublicKey.startsWith('channel-')) return false;
        return true;
      });
      dataEventEmitter.emitMeshCoreMessagesDeleted({ channelIdx }, this.sourceId);
    }
    return count;
  }

  /**
   * Purge every message for this source (#3981). Returns rows deleted.
   */
  async purgeAllMessages(): Promise<number> {
    const count = await databaseService.meshcore.deleteAllMessagesForSource(this.sourceId);
    invalidatePendingReactions(this.sourceId);
    this.messages = [];
    dataEventEmitter.emitMeshCoreMessagesDeleted({ all: true }, this.sourceId);
    return count;
  }

  isConnected(): boolean {
    return this.connected;
  }

  // ============ Heartbeat / auto-reconnect ============
  //
  // State machine: disconnected → connecting → connected → reconnecting → …
  // Probe is `getDeviceTime()` (cheap RTC read, no RF). N consecutive
  // failures triggers a teardown + exponential-backoff reconnect. See
  // docs/internal/meshcore-design/meshcore-heartbeat-proposal.md for the full design.
  //
  // Companion: the probe goes to the native backend. Repeater (#5563): the
  // probe is the serial CLI `clock`, queued on the same chain as every other
  // console command. Both are opt-in through `heartbeatIntervalSeconds`.
  // A closed or errored Repeater serial port reconnects whether or not the
  // probe is on: see handleSerialPortLost.

  getHeartbeatStatus(): MeshCoreHeartbeatStatus {
    return {
      state: this.connectionState,
      consecutiveFailures: this.heartbeatConsecutiveFailures,
      lastSuccessfulProbeAt: this.heartbeatLastSuccessAt,
      nextReconnectAt: this.nextReconnectAt,
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  /**
   * Start the heartbeat probe loop. Called automatically from connect() for a
   * Companion (native backend) or a Repeater (serial CLI). Idempotent: if
   * interval is 0 or a scheduler is already running, it's a no-op.
   */
  private startHeartbeat(): void {
    const intervalSecs = this.config?.heartbeatIntervalSeconds ?? 0;
    if (intervalSecs <= 0) {
      // Heartbeat disabled — preserves prior behaviour.
      return;
    }
    if (this.heartbeatScheduler?.running) return;
    this.shouldReconnect = true;
    const repeater = this.deviceType === MeshCoreDeviceType.REPEATER;
    const intervalMs = intervalSecs * 1000;
    this.heartbeatScheduler = new HeartbeatScheduler({
      label: `MeshCore:${this.sourceId}`,
      intervalMs,
      timeoutMs: this.config?.heartbeatTimeoutMs ?? 5000,
      probe: (t) => (repeater ? this.repeaterHeartbeatProbe(t, intervalMs) : this.heartbeatProbe(t)),
      isConnected: () =>
        this.connectionState === 'connected' && (repeater ? !!this.serialPort : !!this.nativeBackend),
      onSuccess: (ms) => this.onHeartbeatOk(ms),
      onFailure: (e) => this.recordHeartbeatFailure(e),
    });
    this.heartbeatScheduler.start();
    logger.info(`[MeshCore:${this.sourceId}] Heartbeat started (every ${intervalSecs}s)`);
  }

  private stopHeartbeat(): void {
    this.heartbeatScheduler?.stop();
    this.heartbeatScheduler = null;
  }

  /**
   * Wire-level probe operation: sends a cheap `get_device_time` RTC read to
   * the native backend and returns `true` on success or throws on failure, so
   * the {@link HeartbeatScheduler} can route the result to the appropriate
   * callback without knowing about MeshCore command vocabulary.
   */
  private async heartbeatProbe(timeoutMs: number): Promise<boolean> {
    if (!this.nativeBackend) {
      throw new Error('no native backend');
    }
    const response = await this.nativeBackend.sendCommand('get_device_time', {}, timeoutMs);
    if (response.success) return true;
    throw new Error(response.error ?? 'probe failed');
  }

  /**
   * Repeater stall probe (#5563): one serial `clock` on the CLI chain. Local
   * serial only, zero airtime. Any `->` reply counts as alive, so a firmware
   * that answers `Unknown command` is not torn down for it. A reply that
   * landed within the last interval skips the send: a busy console is not a
   * stall, and the probe would only queue behind real work.
   */
  private async repeaterHeartbeatProbe(timeoutMs: number, intervalMs: number): Promise<boolean> {
    const last = this.repeaterLastCliReplyAt;
    if (last !== null && Date.now() - last < intervalMs) return true;
    const alive = await this.readRepeaterStat('clock', (reply) => (reply.includes('->') ? true : null), {
      timeoutMs,
      probe: true,
    });
    return alive === true;
  }

  /**
   * The Repeater serial port closed or errored after it opened (#5563): a USB
   * unplug, a device reset, a dead adapter. Always reconnects with the normal
   * backoff, probe or no probe: nothing else would ever notice.
   *
   * Guards: a stale port (already replaced or released) is ignored, and so is
   * our own close from disconnect() / teardownTransportOnly(). A loss while a
   * connect() is still in flight is left to that connect(), which fails on the
   * closed port and retries through its own catch block.
   */
  private handleSerialPortLost(port: unknown, reason: string): void {
    if (this.serialPort !== port) return;
    if (this.intentionalTeardown) return;
    if (this.connectionState !== 'connected') return;
    logger.warn(`[MeshCore:${this.sourceId}] Serial port lost (${reason}); reconnecting`);
    this.shouldReconnect = true;
    this.beginReconnect();
  }

  /** Reject every in-flight command. Each rejection clears its own timers. */
  private rejectPendingCommands(): void {
    for (const [, cmd] of this.pendingCommands) {
      clearTimeout(cmd.timeout);
      cmd.reject(new Error('Disconnected'));
    }
    this.pendingCommands.clear();
  }

  /** Called by the scheduler on a successful probe. */
  private onHeartbeatOk(latencyMs: number): void {
    this.heartbeatConsecutiveFailures = 0;
    this.heartbeatLastSuccessAt = Date.now();
    this.emit('heartbeat_ok', { sourceId: this.sourceId, latencyMs });
  }

  private recordHeartbeatFailure(err: Error): void {
    this.heartbeatConsecutiveFailures += 1;
    const max = this.config?.heartbeatMaxFailures ?? 3;
    this.emit('heartbeat_failed', {
      sourceId: this.sourceId,
      consecutiveFailures: this.heartbeatConsecutiveFailures,
      error: err.message,
    });
    if (this.heartbeatConsecutiveFailures >= max) {
      logger.warn(
        `[MeshCore:${this.sourceId}] Heartbeat threshold reached (${this.heartbeatConsecutiveFailures}/${max}); reconnecting`,
      );
      this.beginReconnect();
    }
  }

  private beginReconnect(): void {
    if (this.connectionState === 'reconnecting' || this.connectionState === 'failed') return;
    this.connectionState = 'reconnecting';
    this.notifyServerConnection(false);
    this.stopHeartbeat();
    // A recovered Repeater serial link must not fire the on-start announce (#5563).
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      this.linkRecoveryReconnect = true;
      dataEventEmitter.emitMeshCoreStatusUpdated({ connected: false }, this.sourceId);
    }
    // Tear down the live transport without clearing shouldReconnect, so the
    // closure that fires after the backoff can re-enter connect().
    void this.teardownTransportOnly().then(() => this.scheduleNextReconnect());
  }

  /**
   * React to a socket/serial-level drop the native backend reported on its own
   * (meshcore.js 'disconnected'), as opposed to a teardown we initiated. Without
   * this, a dropped link left the manager stuck `connected = true`: isConnected()
   * kept returning true, so the Virtual Node server answered AppStart with a
   * stale SelfInfo while real sends silently failed, and — when heartbeat/auto-
   * reconnect is disabled (the default) — nothing ever recovered.
   *
   * When auto-reconnect is enabled (`shouldReconnect`), hand off to the existing
   * backoff machinery. Otherwise just reflect reality: drop to disconnected and
   * stop the VN server so it stops serving a phantom node. The next manual
   * connect() brings everything back.
   */
  private async handleUnexpectedDisconnect(): Promise<void> {
    // Our own disconnect()/teardownTransportOnly() closed the link — expected.
    if (this.intentionalTeardown) return;
    // Already past 'connected' (a teardown/reconnect is in flight) — nothing to do.
    if (this.connectionState !== 'connected') return;

    logger.warn(`[MeshCore:${this.sourceId}] Connection lost (native backend socket closed)`);

    if (this.shouldReconnect) {
      // Heartbeat-style auto-reconnect is enabled: drive the existing teardown +
      // exponential-backoff path (which stops the VN server and reconnects).
      this.beginReconnect();
      return;
    }

    // Auto-reconnect disabled: surface the disconnect so the UI updates and the
    // VN server stops answering with a stale identity. Mirrors disconnect()'s
    // user-visible side effects without clearing the cached node/contacts.
    // Set connectionState first so a re-emitted 'disconnected' from the backend
    // teardown below short-circuits on the `!== 'connected'` guard above.
    this.connected = false;
    this.connectionState = 'disconnected';
    this.notifyServerConnection(false);
    this.stopHeartbeat();
    this.autoPing.clearAll();
    this.cancelPendingAutoWelcomes();
    await this.stopObserver();
    await this.stopVirtualNodeServer();
    // Release the dead backend. Without this `nativeBackend` keeps pointing at a
    // closed connection, so sendBridgeCommand()'s `!nativeBackend` guard never
    // trips and callers get a confusing write-to-closed error instead of a clean
    // "disconnected" until /connect runs. Nulling it also makes the listener's
    // stale-instance guard reject any late event from this backend.
    if (this.nativeBackend) {
      try {
        await this.nativeBackend.disconnect();
      } catch (err) {
        logger.debug(`[MeshCore:${this.sourceId}] dead-backend cleanup threw: ${(err as Error).message}`);
      }
      this.nativeBackend = null;
    }
    this.emit('disconnected');
    dataEventEmitter.emitMeshCoreStatusUpdated({ connected: false }, this.sourceId);
  }

  /**
   * Tear down the transport without clearing `shouldReconnect`. Mirrors the
   * relevant half of `disconnect()` but preserves reconnect intent.
   */
  private async teardownTransportOnly(): Promise<void> {
    // This is a deliberate teardown (heartbeat-driven reconnect); suppress the
    // native backend's own 'disconnected' event so it doesn't re-enter the
    // unexpected-drop path. connect() clears the flag when the reconnect lands.
    this.intentionalTeardown = true;

    // Auto Ping sessions (#5953) end with the link; see disconnect().
    this.autoPing.clearAll();
    // Auto Welcomes waiting out their delay end with the link too.
    this.cancelPendingAutoWelcomes();

    // Stop the Analyzer Observer publisher first (#4457 Phase 2) — same
    // rationale as the VN server below: it shouldn't keep publishing (or hold
    // a socket open) once the underlying transport is going away.
    await this.stopObserver();

    // Stop the Virtual Node server first, same as disconnect() does. Without
    // this, the VN server keeps accepting app connections while isConnected()
    // is false, causing every AppStart to get BadState and the app to loop in
    // "Connecting". The server restarts in connect() once the real node is back.
    await this.stopVirtualNodeServer();

    if (this.nativeBackend) {
      try {
        await this.nativeBackend.disconnect();
      } catch (err) {
        logger.debug(`[MeshCore:${this.sourceId}] Native backend teardown threw: ${(err as Error).message}`);
      }
      this.nativeBackend = null;
    }

    // Repeater serial link (#5563). Without this a stalled port stayed open
    // and the reconnect opened it a second time, the neighbours poll kept
    // ticking against a dead console, and in-flight commands waited out their
    // timeouts. `lastRepeaterNeighborsPollAt` is kept, so the reconnect waits
    // out the rest of the poll interval instead of polling early.
    this.stopRepeaterNeighborsPoll();
    this.repeaterPacketPairer.reset();
    this.repeaterPacketStreamSeen = false;
    this.repeaterLastCliReplyAt = null;
    await this.closeSerialDirect();
    this.rejectPendingCommands();

    this.connected = false;
    // The MeshCore session on the wire is gone — any guest-login state on
    // the previous connection no longer applies. Local node / contacts
    // cache is intentionally preserved; the next connect() will refresh
    // them.
    this.guestLoggedInNodes.clear();
    this.syncedPushTags = null; // #6695: a new connection starts with no push tags
    // Keep `connectionState = 'reconnecting'`; do not clear the local node /
    // contacts cache — the next connect() will refresh them.
  }

  private scheduleNextReconnect(): void {
    // Idempotent: a retry may already be scheduled by an earlier step in the
    // same failure path — e.g. connect()'s catch block schedules one before
    // returning to attemptReconnect(), which would otherwise schedule a
    // second one on top of it, doubling reconnectAttempts (and the backoff
    // growth it drives) and leaking the first timer (#3918 follow-up).
    if (this.reconnectTimer) return;
    if (!this.shouldReconnect) {
      this.connectionState = 'failed';
      return;
    }
    const maxAttempts = this.config?.reconnectMaxAttempts ?? 0;
    if (maxAttempts > 0 && this.reconnectAttempts >= maxAttempts) {
      this.connectionState = 'failed';
      this.emit('reconnect_giveup', { sourceId: this.sourceId });
      logger.warn(`[MeshCore:${this.sourceId}] Reconnect gave up after ${this.reconnectAttempts} attempts`);
      return;
    }

    const initial = this.config?.reconnectInitialDelayMs ?? 1000;
    const cap = this.config?.reconnectMaxDelayMs ?? 60000;
    const delay = Math.min(initial * Math.pow(2, this.reconnectAttempts), cap);
    this.reconnectAttempts += 1;
    this.nextReconnectAt = Date.now() + delay;

    this.emit('reconnecting', {
      sourceId: this.sourceId,
      attempt: this.reconnectAttempts,
      nextDelayMs: delay,
    });
    logger.debug(`[MeshCore:${this.sourceId}] Reconnect attempt ${this.reconnectAttempts} in ${delay}ms`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.shouldReconnect) return;
      void this.attemptReconnect();
    }, delay);
  }

  // ============ Auto-Announce ============
  //
  // Periodic broadcast of an operator-defined status message to one or
  // more MeshCore channels. Mirrors the Meshtastic auto-announce
  // feature, but the firing primitive here is a per-source scheduler
  // (cron OR setInterval) since MeshCore manager instances are 1:N with
  // sources. Both modes call the same runner; the cron path runs from
  // croner with missed-execution recovery, the interval path uses
  // setInterval.

  /**
   * Render a message template against this source's current state.
   * Pulled into an instance method so the announce-preview route can
   * resolve tokens with the right contact list / local node.
   */
  async previewAnnouncementMessage(template: string): Promise<string> {
    return replaceMeshCoreAnnounceTokens(template, this);
  }

  /**
   * (Re)start the auto-announce scheduler based on the current settings
   * for this source. Always stops first so a settings change re-arms
   * the timer cleanly. Safe to call when not yet connected — the runner
   * is a no-op until `connected` is true.
   *
   * `startup` (the source connecting) arms an interval schedule one interval
   * from now. `settingsSaved` sends nothing and places the next interval tick
   * the way the Meshtastic scheduler does ({@link announceFirstTickAfterSaveMs}):
   * an armed tick is kept rather than restarted from the save, and is never
   * earlier than the persisted last run + interval (#6365).
   */
  async startAutoAnnounce(reason: AnnounceStartReason = 'startup'): Promise<void> {
    // The interval tick armed now, if any: a save must not move it earlier.
    const armedNextTickAt = this.announceScheduler?.nextTickAt ?? null;
    // stopAutoAnnounce clears both the scheduler and the advert timer.
    this.stopAutoAnnounce();

    const enabledRaw = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceEnabled');
    if (enabledRaw !== 'true') {
      logger.debug(`[MeshCore:${this.sourceId}] Auto-announce disabled`);
      return;
    }

    const useScheduleRaw = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceUseSchedule')) === 'true';
    const schedule = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceSchedule')) || '0 */6 * * *';
    const intervalHoursRaw = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceIntervalHours');
    const intervalHours = clampIntervalSetting(
      parseInt(intervalHoursRaw || '6', 10) || 6,
      MESHCORE_AUTO_ANNOUNCE_HOURS,
      `[MeshCore:${this.sourceId}] meshcoreAutoAnnounceIntervalHours`,
    );

    let mode: ScheduleMode;
    if (useScheduleRaw) {
      mode = { kind: 'cron', expression: schedule, timezone: await getScheduleTimezone() };
    } else {
      const periodMs = intervalHours * 60 * 60 * 1000;
      mode = { kind: 'interval', intervalMs: periodMs };
      if (reason === 'settingsSaved') {
        const lastStr = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceLastRunAt');
        const lastNum = Number(lastStr);
        const lastAt = lastStr && Number.isFinite(lastNum) && lastNum > 0 ? lastNum : null;
        mode.firstTickDelayMs = announceFirstTickAfterSaveMs(armedNextTickAt, lastAt, periodMs, Date.now());
      }
    }

    this.announceScheduler = new CronOrIntervalScheduler({
      label: `MeshCore:${this.sourceId}`,
      mode,
      onTick: () => {
        void this.runAutoAnnounceCycle(useScheduleRaw ? 'cron' : 'interval');
      },
    });

    if (!this.announceScheduler.start()) {
      // cron expression was invalid; warning already logged by the scheduler
      logger.warn(`[MeshCore:${this.sourceId}] Auto-announce: invalid cron expression "${schedule}", not scheduling`);
      this.announceScheduler = null;
      return;
    }

    if (useScheduleRaw) {
      logger.info(`[MeshCore:${this.sourceId}] Auto-announce: cron scheduled (${schedule})`);
    } else {
      const firstTick = mode.kind === 'interval' && mode.firstTickDelayMs !== undefined
        ? `, next in ${Math.round(mode.firstTickDelayMs / 60_000)} min (${reason})`
        : '';
      logger.info(`[MeshCore:${this.sourceId}] Auto-announce: interval scheduled every ${intervalHours}h${firstTick}`);
    }
  }

  /** Cancel the announce scheduler and any pending advert timer. Idempotent. */
  stopAutoAnnounce(): void {
    if (this.announceScheduler) {
      this.announceScheduler.stop();
      this.announceScheduler = null;
    }
    if (this.autoAnnounceAdvertTimer) {
      clearTimeout(this.autoAnnounceAdvertTimer);
      this.autoAnnounceAdvertTimer = null;
    }
  }

  /**
   * Fire one announcement cycle immediately — broadcast the rendered
   * template to every configured channel, optionally followed by an
   * advert. Returns the number of channels successfully transmitted to
   * so the route handler can surface partial failures.
   */
  async runAutoAnnounceCycle(reason: 'cron' | 'interval' | 'on_start' | 'manual'): Promise<{ sent: number; total: number }> {
    // Receive-only (#4547): first statement, before any guarded primitive.
    if (!this.canTransmit()) {
      logger.debug(`⏭️ [MeshCore:${this.sourceId}] Auto-announce: Skipping (${reason}) - receive-only mode`);
      return { sent: 0, total: 0 };
    }
    if (!this.connected) {
      logger.debug(`[MeshCore:${this.sourceId}] Auto-announce: skipping (${reason}) — not connected`);
      return { sent: 0, total: 0 };
    }
    if (this.deviceType === MeshCoreDeviceType.REPEATER) {
      logger.debug(`[MeshCore:${this.sourceId}] Auto-announce: skipping (${reason}) — repeater cannot transmit chat`);
      return { sent: 0, total: 0 };
    }

    const message = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceMessage')) || '';
    if (!message.trim()) {
      logger.debug(`[MeshCore:${this.sourceId}] Auto-announce: skipping (${reason}) — empty template`);
      return { sent: 0, total: 0 };
    }

    const channelsCsv = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceChannelIndexes')) || '';
    const channelIndexes = channelsCsv
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => parseInt(s, 10))
      .filter(n => Number.isFinite(n));

    if (channelIndexes.length === 0) {
      logger.debug(`[MeshCore:${this.sourceId}] Auto-announce: skipping (${reason}) — no channels configured`);
      return { sent: 0, total: 0 };
    }

    // Scope/region for the announcement (#3833). No trigger message, so 'trigger'
    // mode degrades to inherit. `undefined` (inherit) preserves prior behavior
    // where the per-channel / source-default scope already applied.
    const scopeOverride = MeshCoreManager.resolveAutomationScopeOverride({
      scopeMode: (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceScopeMode')) as MeshCoreAutomationScopeMode | undefined,
      scopeName: (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceScopeName')) ?? undefined,
    });

    const rendered = await replaceMeshCoreAnnounceTokens(message, this);
    // One call for every channel (#6316): part by part, so each channel gets
    // its parts in order. `sent` counts channels where every part went out.
    const split = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceSplitLongMessages')) === 'true';
    const senderName = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceSenderName')) || undefined;
    let sent = 0;
    try {
      const res = await this.sendAutomatedText(rendered, {
        channelIdxs: channelIndexes, scopeOverride, split, label: 'Auto-announce', senderName,
      });
      sent = res.perTarget.filter((t) => t.sentParts === res.totalParts && res.totalParts > 0).length;
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Auto-announce: send threw: ${(err as Error).message}`);
    }

    this.autoAnnounceLastRunAt = Date.now();
    await databaseService.settings.setSourceSetting(this.sourceId, 'meshcoreAutoAnnounceLastRunAt', String(this.autoAnnounceLastRunAt));
    logger.debug(`[MeshCore:${this.sourceId}] Auto-announce (${reason}): ${sent}/${channelIndexes.length} channels`);

    // Optional advert burst N seconds after the announcement.
    const advertEnabled = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceAdvertEnabled')) === 'true';
    if (advertEnabled) {
      // Absent mode = a burst configured before the field existed → flood (legacy).
      const advertMode = resolveMeshCoreAdvertMode(
        await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceAdvertMode'),
        LEGACY_MESHCORE_ADVERT_MODE,
      );
      const delayRaw = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoAnnounceAdvertDelaySeconds');
      const delaySec = Math.max(0, Math.min(600, parseInt(delayRaw || '30', 10) || 30));
      if (this.autoAnnounceAdvertTimer) clearTimeout(this.autoAnnounceAdvertTimer);
      this.autoAnnounceAdvertTimer = setTimeout(() => {
        this.autoAnnounceAdvertTimer = null;
        // Receive-only (#4547): first statement in this callback, before the
        // guarded sendAdvert() primitive — the flag can flip during the delay.
        if (!this.canTransmit()) {
          logger.debug(`⏭️ [MeshCore:${this.sourceId}] Auto-announce advert burst: Skipping - receive-only mode`);
          return;
        }
        if (!this.connected) return;
        void this.sendAutomatedAdvert(advertMode, 'Auto-announce advert burst').then((r) => {
          if (!r.sent && r.reason) {
            logger.debug(`[MeshCore:${this.sourceId}] Auto-announce: advert burst not sent: ${r.reason}`);
          }
        }).catch((err: Error) => {
          logger.warn(`[MeshCore:${this.sourceId}] Auto-announce: advert burst failed: ${err.message}`);
        });
      }, delaySec * 1000);
    }

    return { sent, total: channelIndexes.length };
  }

  /** Read-only view for the route handler / UI. */
  getAutoAnnounceStatus(): { enabled: boolean; lastRunAt: number } {
    return {
      enabled: this.announceScheduler?.running ?? false,
      lastRunAt: this.autoAnnounceLastRunAt,
    };
  }

  // ============ Timer Triggers ============
  //
  // Operator-defined recurring jobs. Each trigger persists as an entry
  // in the JSON blob at `meshcoreTimerTriggers` and gets scheduled on
  // start (or whenever settings are saved). A trigger may either:
  //   - send a text message to a channel/contact (with token expansion)
  //   - run an advert
  // Script execution is intentionally not wired here yet — the
  // existing /api/scripts surface is shared with Meshtastic and the
  // sandbox semantics need a follow-up to handle MeshCore context.

  /**
   * Reload all timer-trigger schedules from settings. Idempotent —
   * cancels existing schedules first.
   */
  async startTimerTriggers(): Promise<void> {
    this.stopTimerTriggers();
    const raw = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreTimerTriggers')) || '[]';
    let triggers: MeshCoreTimerTrigger[] = [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) triggers = parsed as MeshCoreTimerTrigger[];
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Timer triggers: failed to parse JSON: ${(err as Error).message}`);
      return;
    }

    const timezone = await getScheduleTimezone();
    for (const trigger of triggers) {
      if (!trigger || !trigger.id || !trigger.enabled) continue;
      // M5: warn about a stored channel list over the cap now, not at the first fire.
      if (trigger.destination !== 'dm') this.timerChannelIndexes(trigger);
      this.armTimerTrigger(trigger, timezone);
    }
  }

  /**
   * The Schedule time zone changed (#7019): move the cron schedules armed now
   * to the new zone. Sends nothing, arms nothing that was not armed, and leaves
   * interval schedules alone, since re-arming one would restart its wait.
   */
  async applyScheduleTimezone(): Promise<void> {
    if (this.announceScheduler && this.announceScheduler.nextTickAt === null) {
      await this.startAutoAnnounce('settingsSaved');
    }
    if (this.timerTriggerCrons.size === 0) return;
    const timezone = await getScheduleTimezone();
    const raw = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreTimerTriggers')) || '[]';
    let triggers: MeshCoreTimerTrigger[];
    try { triggers = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(triggers)) return;
    // No await from here on: a stop or a save in between must not leave two jobs.
    for (const [id, job] of [...this.timerTriggerCrons]) {
      const trigger = triggers.find(t => t?.id === id);
      if (!trigger?.enabled || trigger.scheduleType === 'interval') continue;
      job.stop();
      this.timerTriggerCrons.delete(id);
      this.armTimerTrigger(trigger, timezone);
    }
  }

  /** Cancel every armed timer trigger. */
  stopTimerTriggers(): void {
    for (const job of this.timerTriggerCrons.values()) {
      try { job.stop(); } catch { /* ignore */ }
    }
    this.timerTriggerCrons.clear();
    for (const handle of this.timerTriggerIntervals.values()) {
      clearInterval(handle);
    }
    this.timerTriggerIntervals.clear();
  }

  private armTimerTrigger(trigger: MeshCoreTimerTrigger, timezone?: string): void {
    // A timer that splits long messages sends up to 3 parts per channel per
    // fire, so the routes refuse one faster than every 5 minutes (#6316). A
    // value stored another way (generic settings POST, restore) must not run
    // faster either: clamp it here, where the timer is armed.
    const splitFloorApplies = trigger.multiline === true && trigger.responseType !== 'advert';
    if (trigger.scheduleType === 'interval') {
      let minutes = Math.max(1, Math.min(60 * 24 * 7, trigger.intervalMinutes || 0));
      if (!Number.isFinite(minutes) || minutes <= 0) {
        logger.warn(`[MeshCore:${this.sourceId}] Timer trigger ${trigger.id}: invalid interval, skipping`);
        return;
      }
      if (splitFloorApplies && minutes < SPLIT_TIMER_MIN_INTERVAL_MINUTES) {
        logger.warn(`[MeshCore:${this.sourceId}] Timer trigger ${trigger.id}: split timer interval ${minutes}m raised to the ${SPLIT_TIMER_MIN_INTERVAL_MINUTES}m minimum`);
        minutes = SPLIT_TIMER_MIN_INTERVAL_MINUTES;
      }
      const handle = setInterval(() => {
        // Receive-only (#4547): first statement in the interval callback,
        // before it reaches runTimerTrigger()'s guarded send primitives.
        if (!this.canTransmit()) {
          logger.debug(`⏭️ [MeshCore:${this.sourceId}] Timer trigger ${trigger.id}: Skipping - receive-only mode`);
          return;
        }
        void this.runTimerTrigger(trigger.id).catch((err: Error) => {
          logger.warn(`[MeshCore:${this.sourceId}] Timer trigger ${trigger.id} run failed: ${err.message}`);
        });
      }, minutes * 60 * 1000);
      this.timerTriggerIntervals.set(trigger.id, handle);
      logger.info(`[MeshCore:${this.sourceId}] Timer trigger "${trigger.name}" (interval ${minutes}m) armed`);
    } else {
      const expr = trigger.cronExpression || '';
      if (!validateCron(expr)) {
        logger.warn(`[MeshCore:${this.sourceId}] Timer trigger ${trigger.id}: invalid cron "${expr}", skipping`);
        return;
      }
      // A cron expression can't be clamped, so skip any fire that lands
      // within the floor of the last one this arm let through.
      const cronGap = splitFloorApplies ? timerMinGapMinutes(trigger) : null;
      const enforceFloor = cronGap !== null && cronGap < SPLIT_TIMER_MIN_INTERVAL_MINUTES;
      if (enforceFloor) {
        logger.warn(`[MeshCore:${this.sourceId}] Timer trigger ${trigger.id}: split timer cron "${expr}" fires every ${cronGap}m; fires closer than ${SPLIT_TIMER_MIN_INTERVAL_MINUTES}m apart will be skipped`);
      }
      // Seeded at arm time: a save or reconnect re-arms the timer, and that
      // must not count as a fire or let the next tick through early.
      let lastFloorFireAt = Date.now();
      try {
        const job = scheduleCron(expr, () => {
          // Receive-only (#4547): first statement in the cron callback,
          // before it reaches runTimerTrigger()'s guarded send primitives.
          if (!this.canTransmit()) {
            logger.debug(`⏭️ [MeshCore:${this.sourceId}] Timer trigger ${trigger.id}: Skipping - receive-only mode`);
            return;
          }
          if (enforceFloor) {
            const now = Date.now();
            if (now - lastFloorFireAt < SPLIT_TIMER_MIN_INTERVAL_MINUTES * 60_000) {
              logger.debug(`⏭️ [MeshCore:${this.sourceId}] Timer trigger ${trigger.id}: Skipping - under the split timer minimum interval`);
              return;
            }
            lastFloorFireAt = now;
          }
          void this.runTimerTrigger(trigger.id).catch((err: Error) => {
            logger.warn(`[MeshCore:${this.sourceId}] Timer trigger ${trigger.id} run failed: ${err.message}`);
          });
        }, { timezone });
        this.timerTriggerCrons.set(trigger.id, job);
        logger.info(`[MeshCore:${this.sourceId}] Timer trigger "${trigger.name}" (cron ${expr}) armed`);
      } catch (err) {
        logger.warn(`[MeshCore:${this.sourceId}] Timer trigger ${trigger.id}: failed to schedule cron: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Execute a single timer trigger by ID (used both by the scheduler
   * callback and by the manual "Test trigger" button). Re-reads the
   * trigger from settings so a freshly-saved template fires on the
   * next tick without a restart.
   */
  async runTimerTrigger(triggerId: string): Promise<{ ok: boolean; reason?: string }> {
    if (!this.connected) return { ok: false, reason: 'not connected' };
    if (this.deviceType === MeshCoreDeviceType.REPEATER) return { ok: false, reason: 'repeater cannot transmit chat' };

    const raw = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreTimerTriggers')) || '[]';
    let triggers: MeshCoreTimerTrigger[];
    try { triggers = JSON.parse(raw); } catch { triggers = []; }
    const trigger = triggers.find(t => t?.id === triggerId);
    if (!trigger) return { ok: false, reason: 'trigger not found' };

    // Pre-build the dispatch closure so the script + text paths route
    // through identical destination logic. Returns false when the
    // trigger has no destination — the caller surfaces that reason.
    // Scope/region for the timer message (#3833). No trigger message, so
    // 'trigger' mode degrades to inherit (channel/source default).
    const scopeOverride = MeshCoreManager.resolveAutomationScopeOverride(trigger);
    // Multi-channel (#6230): read the channels array, coercing an old
    // single-channel timer into a one-item array.
    const channelIndexes = this.timerChannelIndexes(trigger);
    // Every channel gets part 1, then part 2, and so on (#6230, #6316). With
    // split off the text is truncated to the byte cap, as on the air today.
    // `allowSplit` is false for a script that emits several messages.
    const dispatch = async (text: string, allowSplit = true): Promise<boolean> => {
      const split = trigger.multiline === true && allowSplit;
      const label = `Timer ${trigger.id}`;
      if (trigger.destination === 'dm' && trigger.contactPublicKey) {
        return (await this.sendAutomatedText(text, {
          toPublicKey: trigger.contactPublicKey, scopeOverride, split, label,
        })).ok;
      }
      if (channelIndexes.length === 0) return false;
      return (await this.sendAutomatedText(text, {
        channelIdxs: channelIndexes, scopeOverride, split, label, senderName: trigger.senderName,
        // M5: 10 s between channels so floods do not step on each other.
        targetGapMs: MESHCORE_TIMER_CHANNEL_GAP_MS,
      })).ok;
    };

    let ok = true;
    let reason: string | undefined;
    try {
      if (trigger.responseType === 'advert') {
        // Absent mode = trigger saved before the field existed → flood (legacy).
        const result = await this.sendAutomatedAdvert(
          resolveMeshCoreAdvertMode(trigger.advertMode, LEGACY_MESHCORE_ADVERT_MODE),
          `Timer trigger ${trigger.id}`,
        );
        ok = result.sent;
        if (!ok) reason = result.reason ?? 'advert failed';
      } else if (trigger.responseType === 'script') {
        if (!trigger.scriptPath) {
          ok = false;
          reason = 'script trigger missing scriptPath';
        } else if (trigger.destination !== 'dm' && channelIndexes.length === 0) {
          ok = false;
          reason = 'no destination configured';
        } else {
          const env = this.buildMeshCoreTimerScriptEnv(trigger);
          const result = await this.runMeshCoreScript(trigger.scriptPath, trigger.scriptArgs, env, dispatch, `Timer ${trigger.id}`);
          ok = result.success;
          if (!ok) reason = result.error || 'script execution failed';
        }
      } else {
        const body = await replaceMeshCoreAnnounceTokens(trigger.response || '', this);
        if (trigger.destination === 'dm' && trigger.contactPublicKey) {
          ok = await dispatch(body);
          if (!ok) reason = 'DM send failed';
        } else if (channelIndexes.length > 0) {
          ok = await dispatch(body);
          if (!ok) reason = 'channel send failed';
        } else {
          ok = false;
          reason = 'no destination configured';
        }
      }
    } catch (err) {
      ok = false;
      reason = (err as Error).message;
    }

    await this.recordTimerTriggerResult(triggerId, ok, reason);

    return { ok, reason };
  }

  /** Serializes timer last-run writes on this source (see recordTimerTriggerResult). */
  private timerResultWrites: Promise<void> = Promise.resolve();

  /**
   * Persist one timer's last-run state. Re-reads the trigger list at write
   * time instead of reusing the copy read before the script ran: a script can
   * run for many seconds, and writing that stale copy back erased another
   * timer's result when two fired together, and reverted any timer edits the
   * user saved during the run. Writes on one source are queued so two results
   * can't interleave their read and write. A trigger deleted during the run is
   * not re-added.
   */
  private recordTimerTriggerResult(triggerId: string, ok: boolean, reason?: string): Promise<void> {
    const write = this.timerResultWrites.then(async () => {
      const raw = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreTimerTriggers')) || '[]';
      let current: MeshCoreTimerTrigger[];
      try { current = JSON.parse(raw); } catch { return; }
      if (!Array.isArray(current) || !current.some(t => t?.id === triggerId)) return;
      const updated = current.map(t => t?.id === triggerId
        ? { ...t, lastRun: Date.now(), lastResult: ok ? 'success' as const : 'error' as const, lastError: ok ? undefined : reason }
        : t);
      await databaseService.settings.setSourceSetting(this.sourceId, 'meshcoreTimerTriggers', JSON.stringify(updated));
    });
    this.timerResultWrites = write.catch((err: Error) => {
      logger.warn(`[MeshCore:${this.sourceId}] Timer trigger ${triggerId}: could not save last-run result: ${err.message}`);
    });
    return this.timerResultWrites;
  }

  // ============ Auto-Responder ============
  //
  // Multi-pattern incoming-message reactor. Mirrors the high-level
  // shape of the Meshtastic AutoResponder but intentionally narrower:
  // text responses only, no script/HTTP/traceroute branches in v1.
  // Triggers are read live on each message so a settings save takes
  // effect on the next incoming packet without a restart.

  private autoResponderRegexCache: Map<string, CompiledResponderTrigger | null> = new Map();

  /**
   * Build the env map for a script invocation triggered by an incoming
   * message. Variable names are intentionally shared with the
   * Meshtastic side (MESSAGE, FROM_NODE, NODE_ID, CHANNEL, IS_DIRECT,
   * SNR, FROM_LONG_NAME, FROM_SHORT_NAME) so a script that targets
   * common fields runs on both stacks. MeshCore-specific values get
   * MESHCORE_-prefixed names.
   */
  private buildMeshCoreResponderScriptEnv(
    message: MeshCoreMessage,
    isDM: boolean,
    channelIdx: number | undefined,
    trigger: MeshCoreAutoResponderTrigger,
    hops: number | null,
    route: string | null,
  ): Record<string, string> {
    const routing = this.routeTokenValues(hops, route, message.scopeName, message.scopeCode);
    const env: Record<string, string> = {
      MESSAGE: message.text || '',
      FROM_NODE: message.fromPublicKey || '',
      NODE_ID: message.fromPublicKey ? message.fromPublicKey.substring(0, 16) : '',
      CHANNEL: typeof channelIdx === 'number' ? String(channelIdx) : '',
      IS_DIRECT: String(isDM),
      TRIGGER: trigger.pattern || '',
      MESHCORE_SOURCE_ID: this.sourceId,
      MESHCORE_DEVICE_TYPE: this.deviceType === MeshCoreDeviceType.COMPANION ? 'companion'
                          : this.deviceType === MeshCoreDeviceType.REPEATER ? 'repeater'
                          : this.deviceType === MeshCoreDeviceType.ROOM_SERVER ? 'room_server'
                          : 'unknown',
      // Same values the {HOPS}/{ROUTE}/{ROUTE_NAMES}/{HASH_SIZE}/{SCOPE}
      // reply tokens render, "—" included (#6402).
      HOPS: routing.hopsStr,
      ROUTE: routing.routeStr,
      ROUTE_NAMES: routing.routeNamesStr,
      HASH_SIZE: routing.hashSizeStr,
      SCOPE: routing.scopeStr,
    };
    if (message.snr !== undefined && message.snr !== null) {
      env.SNR = String(message.snr);
    }
    if (message.fromName) {
      env.FROM_LONG_NAME = message.fromName;
      env.LONG_NAME = message.fromName;
    }
    // Resolve the sender contact to fill in the names: the friendly name
    // lives on the cached contact, not always on the message itself.
    const contact = this.resolveContactByPrefix(message.fromPublicKey);
    if (contact) {
      if (contact.advName || contact.name) {
        const long = contact.advName || contact.name || '';
        env.FROM_LONG_NAME = long;
        env.LONG_NAME = long;
        env.FROM_SHORT_NAME = long.substring(0, 4);
        env.SHORT_NAME = long.substring(0, 4);
      }
      env.FROM_PUBLIC_KEY = contact.publicKey;
    }
    if (this.localNode?.name) env.NODE_LONG_NAME = this.localNode.name;
    return env;
  }

  /**
   * Build the env map for a script invocation triggered by a timer.
   * Lighter than the responder env — there's no incoming-message
   * context — but keeps TIMER_NAME / TIMER_ID so a timer script can
   * branch on which trigger fired it.
   */
  private buildMeshCoreTimerScriptEnv(trigger: MeshCoreTimerTrigger): Record<string, string> {
    const env: Record<string, string> = {
      TIMER_NAME: trigger.name || '',
      TIMER_ID: trigger.id,
      TIMER_SCRIPT: trigger.scriptPath || '',
      MESHCORE_SOURCE_ID: this.sourceId,
      MESHCORE_DEVICE_TYPE: this.deviceType === MeshCoreDeviceType.COMPANION ? 'companion'
                          : this.deviceType === MeshCoreDeviceType.REPEATER ? 'repeater'
                          : this.deviceType === MeshCoreDeviceType.ROOM_SERVER ? 'room_server'
                          : 'unknown',
    };
    // #6230: expose the first selected channel as CHANNEL (back-compat) and
    // the full list as CHANNELS (comma-separated) so scripts can see all of them.
    const idxs = this.timerChannelIndexes(trigger);
    if (idxs.length > 0) {
      env.CHANNEL = String(idxs[0]);
      env.CHANNELS = idxs.join(',');
    }
    if (this.localNode?.name) env.NODE_LONG_NAME = this.localNode.name;
    return env;
  }

  /**
   * Back-compat reader for a MeshCore timer's target channels (#6230). New
   * timers store `channelIndexes`; an old single-channel timer's `channelIndex`
   * is coerced into a one-item array so saved timers keep working.
   */
  private timerChannelIndexes(trigger: MeshCoreTimerTrigger): number[] {
    if (Array.isArray(trigger.channelIndexes) && trigger.channelIndexes.length > 0) {
      // M5: at most 4 channels. The routes reject more; a value stored before
      // that (or restored/imported) is clamped to its first 4 here, the one
      // place every fire reads it.
      const distinct = [...new Set(trigger.channelIndexes)];
      if (distinct.length > MESHCORE_TIMER_MAX_CHANNELS) {
        if (!this.timerChannelClampWarned.has(trigger.id)) {
          this.timerChannelClampWarned.add(trigger.id);
          logger.warn(
            `[MeshCore:${this.sourceId}] Timer trigger "${trigger.name}" (${trigger.id}) lists ${distinct.length} channels; ` +
            `sending to the first ${MESHCORE_TIMER_MAX_CHANNELS} only (${distinct.slice(0, MESHCORE_TIMER_MAX_CHANNELS).join(', ')})`,
          );
        }
        return distinct.slice(0, MESHCORE_TIMER_MAX_CHANNELS);
      }
      return distinct;
    }
    if (typeof trigger.channelIndex === 'number') {
      return [trigger.channelIndex];
    }
    return [];
  }

  /** Timer ids already warned about a channel list over the cap (M5). */
  private timerChannelClampWarned = new Set<string>();

  /** Whitespace-tokenize an argv string. Quoted segments stay intact. */
  private parseScriptArgsString(s: string): string[] {
    if (!s) return [];
    const out: string[] = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) {
      out.push(m[1] ?? m[2] ?? m[3] ?? '');
    }
    return out;
  }

  /**
   * Common script-execution path used by both auto-responder and timer
   * trigger code. Runs the script, then sends each `wouldSendMessages`
   * entry through the supplied dispatch callback. Errors are logged
   * but never thrown — message-loop callers shouldn't crash on a bad
   * script.
   */
  private async runMeshCoreScript(
    scriptPath: string,
    scriptArgsString: string | undefined,
    env: Record<string, string>,
    dispatch: (text: string, allowSplit?: boolean) => Promise<boolean>,
    triggerLabel: string,
  ): Promise<RunScriptResult> {
    const expandedArgs = scriptArgsString
      ? await replaceMeshCoreAnnounceTokens(scriptArgsString, this)
      : '';
    const argv = this.parseScriptArgsString(expandedArgs);
    const result = await runScript({ scriptPath, scriptArgs: argv, env });

    if (!result.success) {
      logger.warn(`[MeshCore:${this.sourceId}] ${triggerLabel} script error: ${scrubScriptSecrets(result.error ?? '')}${result.stderr ? ` | stderr: ${scrubScriptSecrets(result.stderr).substring(0, 200)}` : ''}`);
      return result;
    }

    // Only single-message script output may split (#6316).
    const nonEmpty = result.wouldSendMessages.filter((m) => (m || '').trim());
    const allowSplit = nonEmpty.length === 1;
    for (const msg of result.wouldSendMessages) {
      const trimmed = (msg || '').trim();
      if (!trimmed) continue;
      try {
        const ok = await dispatch(trimmed, allowSplit);
        if (!ok) {
          logger.warn(`[MeshCore:${this.sourceId}] ${triggerLabel} script: send failed for "${scrubScriptSecrets(trimmed).substring(0, 50)}"`);
        }
      } catch (err) {
        logger.warn(`[MeshCore:${this.sourceId}] ${triggerLabel} script: send threw: ${(err as Error).message}`);
      }
    }
    return result;
  }

  /**
   * Compile (and cache) a trigger in its syntax (#5924). Regex mode runs the
   * same checks as the auto-ack validator (length, charset, ReDoS shape),
   * so unsafe patterns are rejected the same way at every surface.
   */
  private getAutoResponderMatcher(pattern: string, syntax: ResponderSyntax): CompiledResponderTrigger | null {
    const key = `${syntax}\u0000${pattern}`;
    if (this.autoResponderRegexCache.has(key)) {
      return this.autoResponderRegexCache.get(key)!;
    }
    const { compiled } = compileResponderTriggerRe2({ pattern, syntax });
    this.autoResponderRegexCache.set(key, compiled);
    return compiled;
  }

  /**
   * On every incoming MeshCore message, run every enabled trigger's
   * regex; on the first match, render the response template and send
   * it. Subsequent triggers are still checked — multiple matches mean
   * multiple replies, which is the documented behavior.
   */
  private async checkAutoResponder(
    message: MeshCoreMessage,
    isDM: boolean,
    channelIdx: number | undefined,
    hops: number | null = null,
    route: string | null = null,
  ): Promise<void> {
    try {
      // A reaction row (#5759) never fires the Auto-Responder.
      if (message.reactionEmoji) return;
      // Receive-only (#4547): first statement inside the try, before any
      // guarded send primitive (and before the settings reads below).
      if (!this.canTransmit()) {
        logger.debug(`⏭️ [MeshCore:${this.sourceId}] Auto-responder: Skipping - receive-only mode`);
        return;
      }
      const enabledRaw = await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoResponderEnabled');
      if (enabledRaw !== 'true') return;

      const raw = (await databaseService.settings.getSettingForSource(this.sourceId, 'meshcoreAutoResponderTriggers')) || '[]';
      let triggers: MeshCoreAutoResponderTrigger[] = [];
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) triggers = parsed as MeshCoreAutoResponderTrigger[];
      } catch {
        return;
      }

      const text = message.text || '';
      if (!text) return;

      // Don't self-reply.
      if (this.localNode && message.fromPublicKey === this.localNode.publicKey) {
        return;
      }
      // Never answer an Auto Ping DM (#5953): two MeshMonitor companions
      // would otherwise reply to each other's pings.
      if (isDM && isAutoPingOutputText(text)) return;

      for (const trigger of triggers) {
        if (!trigger || !trigger.enabled || !trigger.pattern) continue;

        // Channel / DM filter.
        if (isDM && !trigger.listenDMs) continue;
        if (!isDM) {
          if (!Array.isArray(trigger.channels) || trigger.channels.length === 0) continue;
          if (typeof channelIdx !== 'number' || !trigger.channels.includes(channelIdx)) continue;
        }

        const syntax = resolveResponderSyntax(trigger.syntax, 'regex');
        const matcher = this.getAutoResponderMatcher(trigger.pattern, syntax);
        if (!matcher) {
          logger.warn(`[MeshCore:${this.sourceId}] Auto-responder ${trigger.id}: invalid ${syntax} "${trigger.pattern}"`);
          continue;
        }
        const match = matchCompiledResponderTrigger(matcher, text);
        if (!match.matched) continue;

        // Cooldown gate.
        const cooldownMs = Math.max(0, Math.min(3600, trigger.cooldownSeconds || 0)) * 1000;
        if (cooldownMs > 0) {
          const cooldownKey = `${trigger.id}:${message.fromPublicKey || 'unknown'}`;
          const last = this.autoResponderCooldowns.get(cooldownKey) || 0;
          if (Date.now() - last < cooldownMs) continue;
          this.autoResponderCooldowns.set(cooldownKey, Date.now());
        }

        // Build the dispatch closure once — it captures where the
        // response should go (DM to sender vs channel) so the script
        // path and text path can share it.
        const senderContact = this.resolveContactByPrefix(message.fromPublicKey);
        // Scope/region for the reply (#3833): inherit / trigger / unscoped / named.
        const scopeOverride = MeshCoreManager.resolveAutomationScopeOverride(trigger, message);
        // `allowSplit` is false for a script that emits several messages
        // (#6316): only single-message output splits, like Meshtastic.
        const dispatch = async (text: string, allowSplit = true): Promise<boolean> => {
          const split = trigger.multiline === true && allowSplit;
          if (trigger.replyAsDM || isDM) {
            const targetKey = senderContact?.publicKey || message.fromPublicKey;
            return (await this.sendAutomatedText(text, {
              toPublicKey: targetKey, scopeOverride, split, label: `Auto-responder ${trigger.id}`,
            })).ok;
          }
          if (typeof channelIdx === 'number') {
            return (await this.sendAutomatedText(text, {
              channelIdxs: [channelIdx], scopeOverride, split, label: `Auto-responder ${trigger.id}`,
              senderName: trigger.senderName,
            })).ok;
          }
          return false;
        };

        // Pre-send delay (#3953): give a relaying repeater time to finish its
        // own TX before we reply. Applied once per fire (not per dispatch), so
        // a multi-message script response waits once up front rather than
        // before every send. Mirrors the Auto-Acknowledge pre-send delay.
        const preSendDelaySeconds = clampPreSendDelaySeconds(trigger.preSendDelaySeconds);
        if (preSendDelaySeconds > 0) {
          logger.debug(`[MeshCore:${this.sourceId}] Auto-responder ${trigger.id}: waiting ${preSendDelaySeconds}s before reply`);
          await new Promise((resolve) => setTimeout(resolve, preSendDelaySeconds * 1000));
        }

        if (trigger.responseType === 'script') {
          if (!trigger.scriptPath) {
            logger.warn(`[MeshCore:${this.sourceId}] Auto-responder ${trigger.id}: script trigger missing scriptPath`);
            continue;
          }
          const env = this.buildMeshCoreResponderScriptEnv(message, isDM, channelIdx, trigger, hops, route);
          // Captured params reach the script as PARAM_<name>, as on Meshtastic.
          for (const [key, value] of Object.entries(match.params)) env[`PARAM_${key}`] = value;
          await this.runMeshCoreScript(trigger.scriptPath, trigger.scriptArgs, env, dispatch, `Auto-responder ${trigger.id}`);
          continue;
        }

        // Expand both global tokens (version/counts) AND the reply-context
        // tokens (sender/hops/route/snr) so an auto-responder template behaves
        // like an auto-ack template (#3892). senderName comes from the message
        // or the resolved contact.
        const senderName = message.fromName || senderContact?.advName || senderContact?.name || undefined;
        // Captured `{name}` params fill the template first, as on Meshtastic;
        // the reply tokens are expanded after.
        const body = await this.renderReplyTemplate(
          substituteResponderParams(trigger.response || '', match.params),
          message.fromPublicKey,
          senderName,
          message.snr,
          message.timestamp,
          hops,
          route,
          message.scopeName,
          message.scopeCode,
        );
        if (!body.trim()) continue;

        try {
          await dispatch(body);
        } catch (err) {
          logger.warn(`[MeshCore:${this.sourceId}] Auto-responder ${trigger.id} send failed: ${(err as Error).message}`);
        }
      }
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Auto-responder check threw: ${(err as Error).message}`);
    }
  }

  // ============ Auto Ping (#5953) ============
  //
  // `ping N` / `ping stop` DM command, Companion sources only. The session
  // logic lives in meshcoreAutoPing.ts; this is the radio-facing host.

  /**
   * A received DM goes to Auto Ping first. A `ping` command it takes skips
   * the Auto-Responder, as on Meshtastic. Auto-Acknowledge still runs on the
   * command (Meshtastic order); it is fired separately by the caller.
   */
  private async checkAutoPingThenResponder(message: MeshCoreMessage, o: ReceivedMessageOpts): Promise<void> {
    // Only a `ping` command waits on Auto Ping; every other message reaches
    // the Auto-Responder in the same tick, as before #5953.
    if (o.isDM && !message.reactionEmoji && isAutoPingCommandText(message.text)) {
      try {
        if (await this.autoPing.handleCommand(message.fromPublicKey, message.text || '')) return;
      } catch (err) {
        logger.warn(`[MeshCore:${this.sourceId}] Auto-ping command threw: ${(err as Error).message}`);
      }
    }
    await this.checkAutoResponder(message, o.isDM, o.channelIdx, o.hopCount, o.route);
  }

  private createAutoPingController(): MeshCoreAutoPingController {
    return new MeshCoreAutoPingController({
      sourceId: this.sourceId,
      isCompanion: () => this.deviceType === MeshCoreDeviceType.COMPANION,
      canTransmit: () => this.canTransmit(),
      isConnected: () => this.connected,
      isOwnKey: (prefix) =>
        isOwnPublicKeyPrefix(prefix)
        || (!!this.localNode?.publicKey && !!prefix && this.localNode.publicKey.toLowerCase().startsWith(prefix.toLowerCase())),
      resolveContact: (prefix) => {
        const c = this.resolveContactByPrefix(prefix);
        if (!c) return undefined;
        return {
          publicKey: c.publicKey,
          name: c.advName || c.name || `${c.publicKey.substring(0, 8)}…`,
          // A known out path (pathLen set, 0 = zero-hop) means the DM goes
          // direct; null is the firmware's OUT_PATH_UNKNOWN, so it floods.
          direct: c.pathLen !== null && c.pathLen !== undefined,
        };
      },
      getSetting: (key) => databaseService.settings.getSettingForSource(this.sourceId, key),
      sendPing: (text, publicKey) => this.sendAutoPingDm(text, publicKey),
      sendReply: (text, publicKey) => this.sendMessage(text, publicKey),
      markPingFailed: (messageId, ackCrc) => this.failDmDelivery(messageId, ackCrc),
      recordMeshTx: () => this.recordMeshTx(),
      hasManualMeshReservation: () => this.hasManualMeshReservation(),
    });
  }

  /**
   * One ping DM with NO ack-timeout retry. The normal DM cadence (#3977)
   * resends up to three times and resets the path for a flood on the last
   * try. For a ping that would add up to 3 more transmissions, change the
   * route under test, and make the ack code the session waits on stale.
   */
  private async sendAutoPingDm(text: string, publicKey: string): Promise<{ ok: boolean; ackCrc?: number; estTimeoutMs?: number; messageId?: string }> {
    const result = await this.sendMessageWithResult(text, publicKey);
    if (!result.ok) return { ok: false };
    const crc = result.expectedAckCrc;
    if (typeof crc === 'number') {
      const pending = this.pendingDmRetries.get(crc);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingDmRetries.delete(crc);
      }
    }
    return { ok: true, ackCrc: crc, estTimeoutMs: result.estTimeout, messageId: result.message?.id };
  }

  /** Active Auto Ping sessions on this source, for the settings route. */
  getAutoPingSessions(): MeshCoreAutoPingSessionInfo[] {
    return this.autoPing.getSessions();
  }

  /** Stop one Auto Ping session from the UI. False when there was none. */
  stopAutoPingSession(requesterPublicKey: string): boolean {
    return this.autoPing.stopSession(requesterPublicKey, 'force_stopped');
  }

  /**
   * Re-arm the per-source auto-delete-by-distance scheduler from freshly-saved
   * settings (#6224). `start()` is idempotent (it stops first) and a no-op when
   * the source has the feature disabled, so the settings route calls this after
   * every save to pick up a new interval / home / threshold immediately — the
   * same contract the Meshtastic and MQTT sources already use on save. A save
   * never brings a run forward: the next one stays at last run + interval (#6365).
   */
  async restartDistanceDeleteScheduler(): Promise<void> {
    await this.distanceDeleteScheduler.start('settingsSaved');
  }

  /** Whether an auto-delete-by-distance run is scheduled on this source. */
  isDistanceDeleteRunning(): boolean {
    return this.distanceDeleteScheduler.running;
  }

  /** Re-arm the per-source auto-favorite sweep from freshly-saved settings (#6224). */
  async restartAutoFavoriteScheduler(): Promise<void> {
    await this.autoFavoriteScheduler.start();
  }

  /** Whether the auto-favorite periodic sweep is armed on this source. */
  isAutoFavoriteRunning(): boolean {
    return this.autoFavoriteScheduler.running;
  }

  /** Run one auto-favorite sweep now (manual "run now" / the scheduler). (#6224) */
  async runAutoFavoriteSweep(): Promise<{ favorited: number; unfavorited: number }> {
    return runAutoFavoriteSweepService(this);
  }

  /**
   * Auto Welcome (#6224): greet a genuinely-new, named contact once. Called
   * fire-and-forget from the new-node-discovered hook. Takes a per-key lock so
   * two discovery events can't both schedule a greeting, then, under the
   * per-source welcome lock, resolves the decision (enabled / chat node / once
   * / name / hop gate / hourly cap / advert cap) and RESERVES its cap slots
   * (one per channel, #6739), so welcomes still waiting count against the cap.
   * Over a cap is dropped, never queued. Sends ONCE, no retry: a DM to a
   * pathless node floods, so a retry would too.
   *
   * Sequence (#6738): wait delaySeconds, then (when the pre-welcome advert is
   * on) flood one advert and wait advertWaitSeconds, then re-decide and send.
   */
  private async checkAutoWelcome(contact: MeshCoreContact): Promise<void> {
    const key = contact.publicKey?.toLowerCase();
    if (!key || this.welcomingNodes.has(key)) return;
    this.welcomingNodes.add(key);

    let scheduled = false;
    try {
      const epoch = this.autoWelcomeEpoch;
      const wc: AutoWelcomeContact = {
        publicKey: contact.publicKey,
        advName: contact.advName,
        name: contact.name,
        pathLen: contact.pathLen,
        advType: contact.advType,
      };
      const { decision, settings } = await withAutoWelcomeLock(this.sourceId, async () => {
        const d = await resolveAutoWelcome(this.sourceId, wc, Date.now(), this.autoWelcomeReserved, { checkAdvertCap: true });
        if (d.action === 'skip') return { decision: d, settings: null };
        const s = await readAutoWelcomeSettings(this.sourceId);
        this.reserveAutoWelcomeSlots(key, d.sendCount);
        return { decision: d, settings: s };
      });
      if (decision.action === 'skip' || !settings) {
        if (decision.action === 'skip' && decision.reason !== 'disabled' && decision.reason !== 'already_welcomed') {
          logger.debug(`[MeshCoreAutoWelcome:${this.sourceId}] skip ${key.substring(0, 12)}… (${this.describeWelcomeSkip(decision)})`);
        }
        return;
      }
      if (epoch !== this.autoWelcomeEpoch) {
        // Pending welcomes were cancelled (disconnect) while we decided.
        this.releaseAutoWelcomeSlot(key);
        return;
      }

      scheduled = true; // the timer now owns the key lock and the reserved slots
      this.scheduleAutoWelcomeStep(key, settings.delaySeconds, () => {
        if (settings.advertBeforeWelcome) void this.advertThenWelcome(wc);
        else void this.fireAutoWelcome(wc);
      });
    } catch (err) {
      logger.warn(`[MeshCoreAutoWelcome:${this.sourceId}] check failed: ${(err as Error).message}`);
    } finally {
      if (!scheduled) this.welcomingNodes.delete(key);
    }
  }

  /** Run `fn` after `seconds` (tracked so a disconnect can cancel it), or now when 0. */
  private scheduleAutoWelcomeStep(key: string, seconds: number, fn: () => void): void {
    if (seconds <= 0) {
      fn();
      return;
    }
    const timer = setTimeout(() => {
      this.autoWelcomeTimers.delete(key);
      fn();
    }, seconds * 1000);
    if (typeof timer.unref === 'function') timer.unref();
    this.autoWelcomeTimers.set(key, timer);
  }

  /** The contact as it is NOW: its advert type or path may have arrived during a wait. */
  private liveWelcomeContact(snapshot: AutoWelcomeContact): AutoWelcomeContact {
    const live = this.contacts.get(snapshot.publicKey);
    return live
      ? { publicKey: snapshot.publicKey, advName: live.advName, name: live.name, pathLen: live.pathLen, advType: live.advType }
      : snapshot;
  }

  /** Reserved sends held by every pending welcome except this key's. */
  private otherAutoWelcomeReservations(key: string): number {
    return Math.max(0, this.autoWelcomeReserved - (this.autoWelcomeReservations.get(key) ?? 0));
  }

  private describeWelcomeSkip(decision: Extract<WelcomeDecision, { action: 'skip' }>): string {
    return decision.detail ? `${decision.reason}: ${decision.detail}` : decision.reason;
  }

  /**
   * Pre-welcome flood advert (#6738). Re-runs the welcome decision first (no
   * advert for a node that is now welcomed, a Repeater, or over the cap), then
   * claims a persisted advert slot (cap = maxPerHour) under the welcome lock
   * and floods one advert from the companion. Over the advert cap, or if the
   * advert fails, the welcome is dropped. On success the welcome runs after
   * advertWaitSeconds, giving the new node time to store our contact.
   */
  private async advertThenWelcome(snapshot: AutoWelcomeContact): Promise<void> {
    const key = snapshot.publicKey.toLowerCase();
    const epoch = this.autoWelcomeEpoch;
    let handedOff = false;
    try {
      const contact = this.liveWelcomeContact(snapshot);
      const step = await withAutoWelcomeLock(this.sourceId, async (): Promise<
        { decision: WelcomeDecision; settings: AutoWelcomeSettings | null; claimed: boolean }
      > => {
        const now = Date.now();
        const d = await resolveAutoWelcome(this.sourceId, contact, now, this.otherAutoWelcomeReservations(key));
        if (d.action === 'skip') return { decision: d, settings: null, claimed: false };
        const s = await readAutoWelcomeSettings(this.sourceId);
        if (!s.advertBeforeWelcome) return { decision: d, settings: s, claimed: false };
        const claimed = await claimWelcomeAdvertSlotUnlocked(this.sourceId, s.maxPerHour, now);
        if (!claimed) return { decision: { action: 'skip', reason: 'advert_capped' }, settings: null, claimed: false };
        return { decision: d, settings: s, claimed: true };
      });
      if (step.decision.action === 'skip' || !step.settings) {
        if (step.decision.action === 'skip') {
          logger.debug(`[MeshCoreAutoWelcome:${this.sourceId}] dropped ${key.substring(0, 12)}… before advert (${this.describeWelcomeSkip(step.decision)})`);
        }
        return;
      }
      if (!step.claimed) {
        // The advert was switched off during the delay: send the welcome now.
        handedOff = true;
        await this.fireAutoWelcome(snapshot);
        return;
      }

      let advertSent = false;
      try {
        // sendAdvert floods with the default scope, serialized with every other send.
        advertSent = await this.sendAdvert('flood');
      } catch (err) {
        logger.warn(`[MeshCoreAutoWelcome:${this.sourceId}] advert failed: ${(err as Error).message}`);
      }
      if (!advertSent) {
        logger.debug(`[MeshCoreAutoWelcome:${this.sourceId}] dropped ${key.substring(0, 12)}… (advert_failed)`);
        return;
      }
      // Stamp the shared mesh-TX floor so schedulers give the welcome room.
      this.recordMeshTx();
      if (epoch !== this.autoWelcomeEpoch) return; // disconnected during the advert

      handedOff = true;
      const waitSeconds = step.settings.advertWaitSeconds;
      logger.debug(`[MeshCoreAutoWelcome:${this.sourceId}] advert sent for ${key.substring(0, 12)}…; welcome in ${waitSeconds}s`);
      this.scheduleAutoWelcomeStep(key, waitSeconds, () => void this.fireAutoWelcome(snapshot));
    } catch (err) {
      logger.warn(`[MeshCoreAutoWelcome:${this.sourceId}] advert step failed: ${(err as Error).message}`);
    } finally {
      if (!handedOff) {
        this.releaseAutoWelcomeSlot(key);
        this.welcomingNodes.delete(key);
      }
    }
  }

  /**
   * Send a scheduled welcome and record it. Re-runs the decision first (the
   * feature may have been disabled, the key welcomed elsewhere, or the cap
   * filled during the wait), counting every OTHER reservation. A channel
   * target posts to each resolved channel (#6739); a saved name with no slot
   * now is skipped as channel_missing. Always releases this welcome's
   * reserved slots and the per-key lock.
   */
  private async fireAutoWelcome(snapshot: AutoWelcomeContact): Promise<void> {
    const key = snapshot.publicKey.toLowerCase();
    try {
      const contact = this.liveWelcomeContact(snapshot);
      const decision = await withAutoWelcomeLock(this.sourceId, () =>
        resolveAutoWelcome(this.sourceId, contact, Date.now(), this.otherAutoWelcomeReservations(key)),
      );
      if (decision.action === 'skip') {
        logger.debug(`[MeshCoreAutoWelcome:${this.sourceId}] dropped ${key.substring(0, 12)}… at send time (${this.describeWelcomeSkip(decision)})`);
        return;
      }
      let sentCount = 0;
      const via: string[] = [];
      if (decision.target === 'dm') {
        if (await this.sendMessage(decision.text, contact.publicKey)) {
          sentCount = 1;
          via.push('dm');
        }
      } else {
        for (const name of decision.missing) {
          logger.debug(`[MeshCoreAutoWelcome:${this.sourceId}] skip channel "${name}" for ${key.substring(0, 12)}… (channel_missing)`);
        }
        for (const ch of decision.channels) {
          const label = welcomeChannelLabel(ch);
          if (await this.sendMessage(decision.text, undefined, ch.channelIdx)) {
            sentCount++;
            via.push(`channel ${label}`);
          } else {
            logger.warn(`[MeshCoreAutoWelcome:${this.sourceId}] welcome send to channel ${label} returned false for ${key.substring(0, 12)}…`);
          }
        }
      }
      if (sentCount > 0) {
        // Recorded BEFORE the slots are released, so the cap never undercounts.
        await recordWelcomeSend(this.sourceId, contact.publicKey, Date.now(), sentCount);
        logger.info(`[MeshCoreAutoWelcome:${this.sourceId}] welcomed ${key.substring(0, 12)}… via ${via.join(', ')}`);
      } else if (decision.target === 'dm') {
        logger.warn(`[MeshCoreAutoWelcome:${this.sourceId}] welcome send returned false for ${key.substring(0, 12)}…`);
      }
    } catch (err) {
      logger.warn(`[MeshCoreAutoWelcome:${this.sourceId}] send failed: ${(err as Error).message}`);
    } finally {
      this.releaseAutoWelcomeSlot(key);
      this.welcomingNodes.delete(key);
    }
  }

  private reserveAutoWelcomeSlots(key: string, count: number): void {
    const n = Math.max(1, count);
    this.autoWelcomeReservations.set(key, (this.autoWelcomeReservations.get(key) ?? 0) + n);
    this.autoWelcomeReserved += n;
  }

  private releaseAutoWelcomeSlot(key: string): void {
    const own = this.autoWelcomeReservations.get(key) ?? 0;
    this.autoWelcomeReservations.delete(key);
    this.autoWelcomeReserved = Math.max(0, this.autoWelcomeReserved - own);
  }

  /**
   * Cancel every welcome still waiting out a delay (pre-send or post-advert)
   * and release its reserved slots. Called on disconnect / transport teardown;
   * a welcome already past its timer finishes (or drops) on its own. Decisions
   * in flight see the epoch change and drop instead of scheduling.
   */
  private cancelPendingAutoWelcomes(): void {
    this.autoWelcomeEpoch++;
    const count = this.autoWelcomeTimers.size;
    for (const [key, timer] of this.autoWelcomeTimers) {
      clearTimeout(timer);
      this.releaseAutoWelcomeSlot(key);
      this.welcomingNodes.delete(key);
    }
    this.autoWelcomeTimers.clear();
    if (count > 0) {
      logger.debug(`[MeshCoreAutoWelcome:${this.sourceId}] cancelled ${count} pending welcome(s)`);
    }
  }

  // ============ Message Forwarding (#5446) ============
  //
  // Copies a matching incoming message to a channel or a contact on this
  // same source. Mesh-safety limits (receive-only, self-origin, forwarded
  // marker, loop break, 5/min/rule, 200 chars) live in forwardingEngine.ts.
  // Channel forwards do NOT opt into auto-retry, so a missed send is dropped
  // rather than repeated.
  private async checkForwarding(
    message: MeshCoreMessage,
    isDM: boolean,
    channelIdx: number | undefined,
  ): Promise<void> {
    try {
      // A reaction row (#5759) is never forwarded.
      if (message.reactionEmoji) return;
      // Source-level master switch (#5537): off = no rule fires, whatever its
      // own flag. Checked before the rules are even parsed.
      if (!(await isForwardingEnabled(this.sourceId))) return;
      const raw = await databaseService.settings.getSettingForSource(this.sourceId, FORWARDING_SETTING_KEY);
      const rules = parseStoredForwardingRules(raw);
      if (!rules.some(r => r.enabled)) return;

      const fromKey = message.fromPublicKey || '';
      const localKey = this.localNode?.publicKey?.toLowerCase();
      // Channel messages carry no sender key (fromPublicKey is a synthetic
      // channel id), so a channel echo of our own post is caught by the
      // sender-name check instead.
      const isSelf = (!!localKey && fromKey.toLowerCase() === localKey)
        || (isDM && isOwnPublicKey(fromKey))
        || (!isDM && !!this.localNode?.name && message.fromName === this.localNode.name)
        || (!isDM && await isLocalMeshCoreSenderName(message.fromName));

      const senderContact = isDM ? this.resolveContactByPrefix(fromKey) : undefined;
      const channelRow = !isDM && typeof channelIdx === 'number'
        ? await databaseService.channels.getChannelById(channelIdx, this.sourceId)
        : null;

      await runForwarding({
        sourceId: this.sourceId,
        rules,
        canTransmit: this.canTransmit() && this.deviceType !== MeshCoreDeviceType.REPEATER,
        message: {
          text: message.text || '',
          isDM,
          channel: typeof channelIdx === 'number' ? channelIdx : null,
          // No sender key on channel messages, so a sender filter can never match them.
          fromNodeId: isDM ? (senderContact?.publicKey || fromKey) : '',
          isSelf,
          fromName: message.fromName || senderContact?.advName || senderContact?.name || undefined,
          channelName: channelRow?.name || undefined,
        },
        send: (action) => action.target.kind === 'dm'
          ? this.sendMessage(action.text, action.target.nodeId)
          : this.sendMessage(action.text, undefined, action.target.channel),
      });
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Forwarding check threw: ${(err as Error).message}`);
    }
  }

  /**
   * Drop the cached compiled-regex Map so a freshly-saved pattern
   * recompiles on the next message. Called by the save route after a
   * triggers update.
   */
  resetAutoResponderRegexCache(): void {
    this.autoResponderRegexCache.clear();
  }

  // ============ Auto-Acknowledge ============
  //
  // Mirrors the Meshtastic auto-acknowledge feature: when an incoming
  // contact_message (DM) or channel_message matches the configured regex,
  // we send a reply. The reply destination is either the same channel,
  // a DM back to the sender, or — if `autoAckUseDM` is set — always a DM
  // regardless of how the message arrived. The reply text supports the
  // same {NODE_ID}/{NODE_NAME}/{DATE}/{TIME}/{SNR}/{VERSION} macros so a
  // single template behaves consistently across both stacks.

  private static readonly AUTO_ACK_DEFAULT_MESSAGE = '🤖 Copy, {NODE_NAME}! {HOPS} hops @ {TIME}';
  private static readonly AUTO_ACK_DEFAULT_REGEX = '^(test|ping)';

  private validateAutoAckRegex(pattern: string): RegExp | null {
    return compileAutoAckRegex(pattern).regex;
  }

  /**
   * Per-message routing values shared by the reply tokens ({HOPS}/{ROUTE}/
   * {ROUTE_NAMES}/{HASH_SIZE}/{SCOPE}) and the responder script env (#6402),
   * so a script sees exactly what a text template would render.
   */
  private routeTokenValues(
    hops: number | null,
    route: string | null,
    scopeName?: string | null,
    scopeCode?: number | null,
  ): { hopsStr: string; routeStr: string; routeNamesStr: string; hashSizeStr: string; scopeStr: string } {
    const hopsStr = hops !== null ? String(hops) : '—';
    // {ROUTE} expands the cached hop-hash chain into a compact arrow-separated
    // list (e.g. "a3→7f→02"), "direct" at zero hops, or "—" when unknown.
    const routeStr = formatRoute(route, hops) ?? '—';
    // {ROUTE_NAMES} is {ROUTE} with each relay hash resolved to a repeater /
    // room-server name from the contact list (raw hex when unknown; the
    // best-fitting whole route on hash collisions, #6991). {HASH_SIZE} is the per-hop
    // path-hash width in bytes (1–3) the original sender stamped into
    // path_len's top two bits — inferred from the hop hex width.
    const routeHops = parsePathHops(route);
    const hashSizeStr = routeHops.length > 0 ? String(pathHashBytesOf(routeHops)) : '—';
    const evidence = routeHops.length > 0 ? peekRouteEvidence(this.sourceId) : null;
    const picks = evidence
      ? pickRouteHops({ hops: routeHops, evidence, receiverKey: this.getLocalTelemetryNodeId() })
      : undefined;
    const routeNamesStr = formatRouteNames(route, hops, this.getContacts(), picks) ?? '—';
    // {SCOPE} resolves to the region name when known, "(unscoped)" when the
    // message was explicitly unscoped (scopeCode === 0), or "—" otherwise (#3865).
    let scopeStr: string;
    if (scopeName && scopeName.length > 0) {
      scopeStr = scopeName;
    } else if (scopeCode === 0) {
      scopeStr = '(unscoped)';
    } else {
      scopeStr = '—';
    }
    return { hopsStr, routeStr, routeNamesStr, hashSizeStr, scopeStr };
  }

  private replaceAutoAckTokens(
    template: string,
    senderPubKey: string,
    senderName: string | undefined,
    snr: number | undefined,
    timestamp: number,
    hops: number | null,
    route: string | null,
    scopeName?: string | null,
    scopeCode?: number | null,
    timeZone?: string,
  ): string {
    const date = new Date(timestamp);
    const longName = senderName || `${senderPubKey.substring(0, 8)}…`;
    const shortName = senderName ? senderName.substring(0, 4) : senderPubKey.substring(0, 4);
    const nodeId = `!${senderPubKey.substring(0, 8)}`;
    const snrStr = snr !== undefined && snr !== null ? snr.toFixed(1) : '—';
    const dateStr = date.toLocaleDateString('en-US', { timeZone });
    const timeStr = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
    const { hopsStr, routeStr, routeNamesStr, hashSizeStr, scopeStr } =
      this.routeTokenValues(hops, route, scopeName, scopeCode);

    return template
      .replace(/\{NODE_ID\}/g, nodeId)
      .replace(/\{NODE_NAME\}/g, longName)
      .replace(/\{LONG_NAME\}/g, longName)
      .replace(/\{SHORT_NAME\}/g, shortName)
      .replace(/\{DATE\}/g, dateStr)
      .replace(/\{TIME\}/g, timeStr)
      .replace(/\{SNR\}/g, snrStr)
      .replace(/\{HOPS\}/g, hopsStr)
      .replace(/\{NUMBER_HOPS\}/g, hopsStr)
      .replace(/\{ROUTE_NAMES\}/g, routeNamesStr)
      .replace(/\{ROUTE\}/g, routeStr)
      .replace(/\{HASH_SIZE\}/g, hashSizeStr)
      .replace(/\{SCOPE\}/g, scopeStr);
  }

  /**
   * Render a reply template (Auto-Acknowledge, Auto-Responder). Runs the
   * per-message reply tokens first — {NODE_ID}/{NODE_NAME}/{LONG_NAME}/
   * {SHORT_NAME} resolve to the SENDER, plus {SNR}/{HOPS}/{ROUTE}/{SCOPE}/
   * {DATE}/{TIME} from the triggering packet — then the global tokens
   * ({VERSION}/{DURATION}/{CONTACTCOUNT}/…) fill in anything left. Both reply
   * surfaces share this path so they accept the SAME placeholders (#3892).
   * Order matters: reply tokens claim {NODE_ID}/{NODE_NAME} before the global
   * pass, so a reply cites the sender rather than the local node.
   */
  private async renderReplyTemplate(
    template: string,
    senderPubKey: string,
    senderName: string | undefined,
    snr: number | undefined,
    timestamp: number,
    hops: number | null,
    route: string | null,
    scopeName?: string | null,
    scopeCode?: number | null,
  ): Promise<string> {
    const withReply = this.replaceAutoAckTokens(
      template,
      senderPubKey,
      senderName,
      snr,
      timestamp,
      hops,
      route,
      scopeName,
      scopeCode,
      await getScheduleTimezone(),
    );
    return replaceMeshCoreAnnounceTokens(withReply, this);
  }

  /**
   * Check an incoming message against the auto-ack configuration and send
   * a reply if it matches.
   *
   * @param message - the just-received message (DM or channel)
   * @param isDirectMessage - true if this arrived as a contact_message (DM)
   * @param channelIdx - channel index when not a DM; undefined for DMs
   */
  private async checkAutoAcknowledge(
    message: MeshCoreMessage,
    isDirectMessage: boolean,
    channelIdx: number | undefined,
    hops: number | null,
    route: string | null,
  ): Promise<void> {
    try {
      // Receive-only (#4547): first statement inside the try, before any
      // guarded send primitive (and before the settings reads below).
      if (!this.canTransmit()) {
        logger.debug(`⏭️ [MeshCore:${this.sourceId}] Auto-ack: Skipping - receive-only mode`);
        return;
      }
      const settings = databaseService.settings;
      const sourceId = this.sourceId;

      const enabled = await settings.getSettingForSource(sourceId, 'meshcoreAutoAckEnabled');
      if (enabled !== 'true') return;

      const regexStr = (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckRegex')) || MeshCoreManager.AUTO_ACK_DEFAULT_REGEX;
      const regex = this.validateAutoAckRegex(regexStr);
      if (!regex) {
        logger.warn(`[MeshCore:${sourceId}] Auto-ack: invalid regex "${regexStr}", skipping`);
        return;
      }

      const text = message.text || '';
      // Never acknowledge an Auto Ping DM (#5953): the default regex
      // `^(test|ping)` would match "Ping 3/20" from another MeshMonitor.
      if (isDirectMessage && isAutoPingOutputText(text)) return;
      if (!regex.test(text)) return;

      // Channel allowlist / DM gate
      if (isDirectMessage) {
        const dmEnabled = (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckDirectMessages')) === 'true';
        if (!dmEnabled) {
          logger.debug(`[MeshCore:${sourceId}] Auto-ack: DM trigger ignored (DM auto-ack disabled)`);
          return;
        }
      } else {
        const channelsRaw = (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckChannels')) || '';
        const enabledChannels = new Set(
          channelsRaw.split(',').map(s => s.trim()).filter(Boolean).map(s => parseInt(s, 10)).filter(n => Number.isFinite(n)),
        );
        if (channelIdx === undefined || !enabledChannels.has(channelIdx)) {
          logger.debug(`[MeshCore:${sourceId}] Auto-ack: channel ${channelIdx} not in allowlist`);
          return;
        }
      }

      // Per-sender ignore list (#4391): keeps a chatty bot from echo-looping
      // with the auto-responder. Checked BEFORE the cooldown so an ignored
      // sender never consumes a cooldown slot. Entries match a public key
      // (or key prefix) and/or a contact/sender name — see meshcoreAutoAckIgnore.ts.
      const ignoreList = parseMeshCoreIgnoreList(
        await settings.getSettingForSource(sourceId, 'meshcoreAutoAckIgnoredNodes'),
      );
      if (!isMeshCoreIgnoreListEmpty(ignoreList)) {
        const senderContact = this.resolveContactByPrefix(message.fromPublicKey);
        if (isMeshCoreSenderIgnored(ignoreList, {
          publicKey: message.fromPublicKey,
          names: [message.fromName, senderContact?.advName, senderContact?.name],
        })) {
          logger.debug(`[MeshCore:${sourceId}] Auto-ack: sender ${message.fromName ?? message.fromPublicKey} is on the ignore list`);
          return;
        }
      }

      // Per-sender cooldown
      const cooldownRaw = await settings.getSettingForSource(sourceId, 'meshcoreAutoAckCooldownSeconds');
      const cooldownSeconds = Math.max(0, parseInt(cooldownRaw || '0', 10) || 0);
      if (cooldownSeconds > 0) {
        const cooldownKey = isDirectMessage
          ? `dm:${message.fromPublicKey}`
          : `ch${channelIdx}:${message.fromPublicKey}`;
        const last = this.autoAckCooldowns.get(cooldownKey) || 0;
        if (Date.now() - last < cooldownSeconds * 1000) {
          logger.debug(`[MeshCore:${sourceId}] Auto-ack: cooldown active for ${cooldownKey}`);
          return;
        }
        this.autoAckCooldowns.set(cooldownKey, Date.now());
      }

      const useDM = (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckUseDM')) === 'true';
      const template = (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckMessage')) || MeshCoreManager.AUTO_ACK_DEFAULT_MESSAGE;
      // Scope/region for the ack reply (#3833): inherit / trigger / unscoped / named.
      const scopeOverride = MeshCoreManager.resolveAutomationScopeOverride({
        scopeMode: (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckScopeMode')) as MeshCoreAutomationScopeMode | undefined,
        scopeName: (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckScopeName')) ?? undefined,
      }, message);

      // Resolve sender's display name from contacts when available
      let senderName = message.fromName;
      if (!senderName && !isDirectMessage) {
        // Channel sender is in the prefix-split fromName; nothing to do
      } else if (!senderName && isDirectMessage) {
        const contact = this.resolveContactByPrefix(message.fromPublicKey);
        senderName = contact?.advName ?? contact?.name ?? undefined;
      }

      const replyText = await this.renderReplyTemplate(
        template,
        message.fromPublicKey,
        senderName,
        message.snr,
        message.timestamp,
        hops,
        route,
        message.scopeName,
        message.scopeCode,
      );

      // Pre-send delay (#3876): give a repeater time to finish its own TX
      // before we reply, so a zero-hop ack isn't dropped. 0 = immediate
      // (default). Safe to await — this handler is invoked fire-and-forget.
      const preSendDelaySeconds = resolveAutoAckPreSendDelaySeconds(
        await settings.getSettingForSource(sourceId, 'meshcoreAutoAckPreSendDelaySeconds'),
      );
      if (preSendDelaySeconds > 0) {
        logger.debug(`[MeshCore:${sourceId}] Auto-ack: waiting ${preSendDelaySeconds}s before reply`);
        await new Promise((resolve) => setTimeout(resolve, preSendDelaySeconds * 1000));
      }

      // Decide destination:
      //  - DM trigger or "always DM" → send as DM (need contact pubkey)
      //  - otherwise → reply on the channel it came in on
      const sendAsDM = isDirectMessage || useDM;

      let dmPublicKey: string | undefined;
      if (sendAsDM) {
        // Need the full contact pubkey to address a DM. fromPublicKey is
        // already the full key for a known contact (#6790); an unknown
        // sender's prefix resolves to nothing here.
        const contact = this.resolveContactByPrefix(message.fromPublicKey);
        if (!contact) {
          logger.warn(`[MeshCore:${sourceId}] Auto-ack: cannot DM unknown contact ${message.fromPublicKey}`);
          return;
        }
        dmPublicKey = contact.publicKey;
      }

      // Fit the reply to the byte cap for its destination (#5564). Split off
      // (default): ONE send, truncated to the cap, so the stored row matches
      // what went on air. Split on: up to MESHCORE_SPLIT_MAX_PARTS marked
      // sends, the last one truncated. Shared with the other automated
      // senders through sendAutomatedText (#6316).
      const splitEnabled = (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckSplitLongMessages')) === 'true';
      await this.sendAutomatedText(replyText, {
        toPublicKey: sendAsDM ? dmPublicKey : undefined,
        channelIdxs: sendAsDM ? undefined : channelIdx === undefined ? [] : [channelIdx],
        scopeOverride,
        split: splitEnabled,
        label: 'Auto-ack',
        // Channel replies only; a DM ignores it (#6937).
        senderName: (await settings.getSettingForSource(sourceId, 'meshcoreAutoAckSenderName')) || undefined,
      });
    } catch (err) {
      logger.error(`[MeshCore:${this.sourceId}] Auto-ack handler threw: ${(err as Error).message}`);
    }
  }

  /** Per-source split mutex (#6316); shared runner in automatedTextSplit (#6330). */
  private splitSequenceLock = new SplitSequenceLock();

  /**
   * Send one automated text (Auto Ack, Auto Responder, timers, Auto Announce,
   * Automation Engine) fitted to the firmware byte cap (#6316).
   *
   * Split off: one send per target, truncated to the cap so the stored row
   * matches the air. Split on: up to MESHCORE_SPLIT_MAX_PARTS marked parts,
   * MESHCORE_SPLIT_PART_GAP_MS apart. Order, gap, mutex, receive-only re-check
   * and drop-on-failure come from the shared `sendAutomatedTextParts`, which
   * Meshtastic uses too (#6330). Chat parts do not stamp recordMeshTx.
   */
  async sendAutomatedText(
    text: string,
    opts: {
      toPublicKey?: string;
      channelIdxs?: number[];
      scopeOverride?: string | null;
      split: boolean;
      label: string;
      /** Trigger identity for the split queue's duplicate drop (M4); default `label`. */
      sequenceKey?: string;
      /** Wait between channels within one part (M5, multi-channel timers). */
      targetGapMs?: number;
      /**
       * Channel sends only (#6341 P4): send as this name through the raw path.
       * A DM ignores it. A name the source does not allow, or a radio that
       * cannot send raw, falls back to the normal send under the node name.
       */
      senderName?: string;
    },
  ): Promise<AutomatedTextResult> {
    const isDm = opts.toPublicKey !== undefined;
    const localName = this.localNode?.name;
    const asName = !isDm && opts.senderName ? await this.resolveAutomatedSenderName(opts.senderName, opts.label) : null;
    const plan = planMeshCoreTextParts(text, {
      isDm, nodeName: localName, split: opts.split,
      maxBytesOverride: asName ? automatedSenderNameMaxBytes(asName, localName) : undefined,
    });
    const targets = isDm
      ? [{ name: 'DM', channel: undefined as number | undefined }]
      : (opts.channelIdxs ?? []).map((c) => ({ name: `channel ${c}`, channel: c as number | undefined }));
    return sendAutomatedTextParts(text, plan, targets, {
      lock: this.splitSequenceLock,
      gapMs: MESHCORE_SPLIT_PART_GAP_MS,
      targetGapMs: opts.targetGapMs,
      // Trigger + real destination (the DM target name is just "DM").
      sequenceKey: `${opts.sequenceKey ?? opts.label}|${isDm ? `dm:${opts.toPublicKey}` : `ch:${(opts.channelIdxs ?? []).join(',')}`}${asName ? `|as:${asName}` : ''}`,
      canTransmit: () => this.canTransmit(),
      logPrefix: `[MeshCore:${this.sourceId}]`,
      label: opts.label,
      sendPart: (t, part) => {
        if (isDm) return this.sendMessage(part, opts.toPublicKey, undefined, opts.scopeOverride);
        if (asName) return this.sendPartAs(part, t.channel as number, asName, opts.scopeOverride, opts.label);
        // Automated sender: opt into channel-send auto-retry (#3979).
        return this.sendMessage(part, undefined, t.channel, opts.scopeOverride, true);
      },
    });
  }

  /**
   * One part under a sender name. A refusal drops this target's later parts
   * (false), like any failed part. It never switches names or retries.
   * `TxDisabledError` propagates so the caller still records a skip.
   */
  private async sendPartAs(
    part: string, channel: number, name: string, scopeOverride: string | null | undefined, label: string,
  ): Promise<boolean> {
    try {
      return (await this.sendChannelMessageAs(part, channel, name, scopeOverride)).ok;
    } catch (err) {
      if (isMeshCoreSenderNameError(err)) {
        logger.warn(`[MeshCore:${this.sourceId}] ${label}: send as "${name}" refused (${err.code}); this target drops its later parts`);
        return false;
      }
      throw err;
    }
  }

  /**
   * Decide, once per automated channel send, whether to use the sender name.
   * Returns the name to send raw under, or null for the normal send. A refused
   * name or a radio that cannot send raw falls back to the node's own name with
   * a warning (#6341 P4): the real name is always honest, and skipping would
   * drop scheduled or reply traffic without a sound.
   */
  private async resolveAutomatedSenderName(raw: string, label: string): Promise<string | null> {
    const decision = await decideSenderName({
      sourceId: this.sourceId, raw, isDm: false, hasChannel: true, localNodeName: this.localNode?.name,
    });
    if (decision.kind === 'none') return null;
    if (decision.kind === 'reject') {
      this.warnSenderNameFallback(label, raw, decision.code, decision.message);
      return null;
    }
    const ver = this.localNode?.firmwareVer;
    if (this.deviceType !== MeshCoreDeviceType.COMPANION) {
      this.warnSenderNameFallback(label, decision.name, 'SOURCE_NOT_COMPANION', 'the source is not a companion radio');
      return null;
    }
    if (typeof ver !== 'number' || ver < MIN_RAW_PACKET_FW_VER) {
      this.warnSenderNameFallback(label, decision.name, 'FIRMWARE_UNSUPPORTED',
        `the radio needs companion protocol v${MIN_RAW_PACKET_FW_VER}+`);
      return null;
    }
    let info: MeshCoreDeviceInfo | null = null;
    try {
      info = await this.deviceQuery();
    } catch (err) {
      logger.debug(`[MeshCore:${this.sourceId}] ${label}: device query for sender name failed: ${(err as Error).message}`);
    }
    if (info?.repeat === true) {
      this.warnSenderNameFallback(label, decision.name, 'CLIENT_REPEAT_ON', 'client repeat is on for this companion');
      return null;
    }
    return decision.name;
  }

  /** Warn once per (source, label, name, code), then debug, so a busy responder cannot flood the log. */
  private warnSenderNameFallback(label: string, name: string, code: string, why: string): void {
    const key = `${this.sourceId}|${label}|${name}|${code}`;
    const msg = `[MeshCore:${this.sourceId}] ${label}: cannot send as "${name}" (${code}: ${why}); sending under the node name`;
    if (this.warnedSenderNameFallbacks.has(key)) {
      logger.debug(msg);
      return;
    }
    if (this.warnedSenderNameFallbacks.size > 500) this.warnedSenderNameFallbacks.clear();
    this.warnedSenderNameFallbacks.add(key);
    logger.warn(`${msg} (further fallbacks for it log at debug)`);
  }

  private readonly warnedSenderNameFallbacks = new Set<string>(); // per source: one busy source never resets another

  private async attemptReconnect(): Promise<void> {
    if (!this.shouldReconnect || !this.config) return;
    try {
      const ok = await this.connect(this.config);
      if (!ok && this.shouldReconnect) {
        this.connectionState = 'reconnecting';
        this.scheduleNextReconnect();
      }
    } catch (err) {
      logger.warn(`[MeshCore:${this.sourceId}] Reconnect attempt threw: ${(err as Error).message}`);
      if (this.shouldReconnect) {
        this.connectionState = 'reconnecting';
        this.scheduleNextReconnect();
      }
    }
  }
}

export { MeshCoreManager };
