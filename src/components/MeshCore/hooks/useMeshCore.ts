/**
 * useMeshCore — centralised MeshCore state + push events / status safety poll.
 *
 * Owns the status / nodes / contacts / messages state for the MeshCore page
 * and exposes the action callbacks the sub-views call.
 *
 * Reads route through `/api/sources/:id/meshcore/*`; connect/disconnect use
 * the generic `/api/sources/:id/{connect,disconnect}` endpoints (no body
 * params — params come from the saved source.config). Initial load is a
 * single `/snapshot` round-trip and live updates come in via Socket.io rooms
 * (`meshcore:message`, `meshcore:contact:updated`, `meshcore:status:updated`,
 * `meshcore:local-node:updated`) joined per sourceId. A 30s status-only poll
 * runs as a safety net; on socket reconnect a `?since=<seqCursor>` catch-up
 * request fills any gap.
 *
 * `enabled: false` short-circuits all fetches; used to honour permission
 * gates that should suppress polling entirely.
 */
import type { PathSuggestion } from '../../../server/services/meshcorePathSuggester.js';
import { parseUsableSenderNames } from './parseUsableSenderNames';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCsrfFetch } from '../../../hooks/useCsrfFetch';
import { useMapContext } from '../../../contexts/MapContext';
import { useWebSocketContext } from '../../../contexts/WebSocketContext';
import { useToast } from '../../ToastContainer';
import { isTxDisabledBody } from '../../../utils/txDisabled';
import { parseJsonResponse } from '../../../utils/parseJsonResponse';
import { senderNameErrorMessage } from '../senderNameErrors';
import { buildOptimisticReaction } from '../meshcoreReactionClient';
import { mergeMeshCoreHeardBy } from '../../../utils/meshcoreHeardBy';
import type { MeshCoreObserverReport } from '../../../utils/meshcoreObserverReport';
import { createNeighboursFetchActions, type MeshCoreNeighboursFetchActions } from './meshcoreNeighboursFetchApi';
import type { MeshCoreAdvertMode } from '../../../types/meshcoreAdvert';
import type {
  MeshCoreMessageEvent,
  MeshCoreContactUpdateEvent,
  MeshCoreStatusUpdateEvent,
  MeshCoreLocalNodeUpdateEvent,
} from '../../../hooks/useWebSocket';
import { MeshCoreContact, mapContactsToNodes } from '../../../utils/meshcoreHelpers';
import { contactFromMeshCoreNode } from '../../../utils/meshcoreNodeRows';
import { remapChannelLastRead, canonicalizePeerKey } from '../meshcoreUnreadStore';
import { remapChannelCustomOrder } from '../meshcoreChannelOrder';
import { emitChannelsReordered, remapChannelKey, slotMoveMap } from '../meshcoreChannelReorderEvents';
import { useMessageSound, meshcoreSoundArgs } from '../../../hooks/useMessageSound';
import { emitFiltersChanged, subscribeFiltersChanged } from '../meshcoreFilterEvents';
import { parseMeshcoreLoginRole, type MeshCoreLoginRole } from '../../../utils/meshcoreLoginRole';

/** A Repeater's readable settings (#6255 P9). Secrets are never in here. */
export interface RepeaterSettingsValues {
  lat?: number;
  lon?: number;
  advertInterval?: number;
  floodAdvertInterval?: number;
  floodMax?: number;
  repeat?: boolean;
  af?: number;
  rxDelay?: number;
  txDelay?: number;
  directTxDelay?: number;
  allowReadOnly?: boolean;
  /** Remote reads (#6256 P10): the node's name, TX power (dBm) and `freq,bw,sf,cr` radio string. */
  name?: string;
  txPower?: number;
  radio?: string;
}

export interface RepeaterCapabilities {
  /** Reboot is always on for a connected Repeater; factory reset is Companion-only. */
  reboot?: boolean;
  powerOff: boolean;
  keyExport: boolean;
  keyImport: boolean;
  factoryReset?: boolean;
  /** Why an action is off, keyed like the flags above. */
  reasons?: Partial<Record<'reboot' | 'powerOff' | 'keyExport' | 'keyImport' | 'factoryReset', string>>;
}

export interface RepeaterSettingsSnapshot {
  values: RepeaterSettingsValues;
  guestPasswordSet: boolean;
  /** Present when the firmware (1.19+) has `ro.password`: true when one is set (#6682). */
  roPasswordSet?: boolean;
  capabilities: RepeaterCapabilities;
  firmware?: { version?: string | null; gates?: unknown };
}

export type RepeaterSettingsPatch = Partial<RepeaterSettingsValues> & {
  adminPassword?: string;
  guestPassword?: string;
  roPassword?: string;
};

export interface RepeaterKeyResult {
  ok: boolean;
  changed?: boolean;
  value?: number | boolean | string;
  error?: string;
  code?: string;
  /** Remote: false when the key was accepted but no readback ran (the run stopped early). */
  verified?: boolean;
}

export interface RepeaterSaveResponse {
  /** False when any key failed (still HTTP 200). */
  ok?: boolean;
  results: Record<string, RepeaterKeyResult>;
  values?: RepeaterSettingsValues;
  guestPasswordSet?: boolean;
  roPasswordSet?: boolean;
  read?: boolean;
  drifted?: boolean;
  /** Remote only: radio commands this request sent. */
  sent?: number;
}

/** Settings groups a remote read asks for one at a time (#6256 P10). */
export type RemoteSettingsGroup = 'identity' | 'adverts' | 'access';

export interface RemoteSettingsReadData {
  values: RepeaterSettingsValues;
  guestPasswordSet: boolean;
  roPasswordSet?: boolean;
  errors: Record<string, string>;
  firmware: string | null;
  deviceType: 'repeater' | 'room';
  sent: number;
  stoppedAt?: string;
}

/** A remote settings call's outcome; errors keep the server code for the form. */
export type RemoteSettingsResult<T> =
  | { ok: true; data: T }
  | { ok: false; code?: string; error: string; field?: string; retryAfterSeconds?: number };

export type TelemetryMode = 'always' | 'device' | 'never';

/**
 * One node that answered a discovery sweep (#4516). Mirrors the server's
 * `MeshCoreDiscoveredNode`. `snr` is what we measured on their response;
 * `snrToNode` is what they measured on our request — the same "there and
 * back" pair the zero-hop ping reports.
 */
export interface DiscoveredNode {
  publicKey: string;
  name: string | null;
  advType: number | null;
  snr: number | null;
  snrToNode: number | null;
  rssi: number | null;
  isNew: boolean;
}

/** A Discover Path request the radio accepted (#5508). */
export interface DiscoverPathStart {
  /** Firmware `suggested_timeout_ms` from the Sent ack (0 = none given). */
  suggestedTimeoutMs: number;
  /** How long to wait for the reply before showing "no response". */
  discoveryTimeoutMs: number;
}

/** Wait budget when the server sends none (MeshCore One's flood default). */
export const DISCOVER_PATH_DEFAULT_TIMEOUT_MS = 30_000;

export interface TracePathResult {
  hops: { index: number; snr: number }[];
  lastSnr: number;
  /** Hop hashes actually traced, one per `hops` entry (#5485). Absent from
   *  older servers; callers fall back to the contact's out-path. */
  path?: string[];
}

/**
 * A trace that went out and got no reply inside the server's wait (#5588).
 * The server never resends it; neither does the UI.
 */
export interface TracePathTimeout {
  timedOut: true;
  /** How long the server waited, in ms (null when it did not say). */
  waitMs: number | null;
}

/**
 * Outcome of a zero-hop ping (#4393). On success the SNR pair tells you how
 * each end heard the other; on failure `error` is the server's actionable
 * reason (out of range, not a Companion, disconnected, unknown contact).
 */
export type ZeroHopPingResult =
  | {
      ok: true;
      /** Path hash byte used — the first byte of the target public key, hex. */
      hopHash: string;
      rttMs: number;
      /** SNR the target measured on our frame; null if the node omitted it. */
      snrToTarget: number | null;
      /** SNR our radio measured on the returning frame. */
      snrFromTarget: number;
    }
  | { ok: false; error: string };

export interface MeshCoreNode {
  publicKey: string;
  name: string;
  advType: number;
  txPower?: number;
  maxTxPower?: number;
  radioFreq?: number;
  radioBw?: number;
  radioSf?: number;
  radioCr?: number;
  lastHeard?: number;
  /** #5390: earliest reception on this source, epoch MILLISECONDS (like lastHeard). */
  firstHeard?: number;
  /** #5553: when the local repeater's `neighbors` table last listed this node
   *  (ms). Unset on a node known only from a heard advert. */
  repeaterNeighborAt?: number;
  rssi?: number;
  snr?: number;
  batteryMv?: number;
  uptimeSecs?: number;
  latitude?: number;
  longitude?: number;
  /** Hop count of the cached forwarding route; null/undefined = unknown. */
  pathLen?: number | null;
  /** #5578: 'telemetry' = live GNSS fix; 'contact' = advert position. */
  positionSource?: string | null;
  /** #5578: did the latest advert heard carry a position? null/unset = unknown. */
  lastAdvertHadPosition?: boolean | null;
  /** P7a #6254: latest checked advert signature (true / false); null or unset = not checked. */
  advertSignatureVerified?: boolean | null;
  /** #6281: persisted clock offset in seconds (positive = node behind); set while flagged, else null. */
  clockOffsetSeconds?: number | null;
  /** #5363: server display-only sign-flip correction metadata. */
  positionSignFlipCorrected?: boolean;
  reportedLatitude?: number;
  reportedLongitude?: number;
  /** #5842: server-applied location override metadata. */
  positionIsOverride?: boolean;
  positionOverrideEnabled?: boolean;
  positionOverrideIsPrivate?: boolean;
  advLocPolicy?: number;
  /** P8a #6257: 0 or 1 (extra ACKs on received DMs). Absent on firmware before v7. */
  multiAcks?: number;
  /** Favorite flag (issue #3588). Pins the node to the top of the list; for a
   *  connected Companion source it also syncs the firmware favourite bit so the
   *  contact is protected from contact-table eviction (#4838). */
  isFavorite?: boolean;
  telemetryModeBase?: TelemetryMode;
  telemetryModeLoc?: TelemetryMode;
  telemetryModeEnv?: TelemetryMode;
  /** Populated from DeviceQuery by the server-side telemetry poller. */
  firmwareVer?: number;
  firmwareBuild?: string;
  model?: string;
  ver?: string;
  /** Channel slots the local device has (DeviceQuery), when it reports them. */
  maxChannels?: number;
}

export type MessageDeliveryStatus = 'sending' | 'sent' | 'delivered' | 'failed';

export interface MeshCoreMessage {
  id: string;
  fromPublicKey: string;
  fromName?: string;
  toPublicKey?: string;
  text: string;
  timestamp: number;
  /** 'text' (default, DMs + channel) or 'room_post' (room server posts). */
  messageType?: string;
  expectedAckCrc?: number;
  estTimeout?: number;
  deliveryStatus?: MessageDeliveryStatus;
  roundTripMs?: number;
  /** Repeaters that re-flooded this outgoing channel message, inferred by
   *  self-echo correlation (#3700). Best-effort; `name` is null when the relay
   *  hash couldn't be resolved to a known contact. */
  heardBy?: Array<{ hash: string; name?: string | null; snr?: number | null; hops?: number | null }>;
  /**
   * Signal-to-noise ratio (dB) of the received packet, as reported by the
   * companion. The server has always sent this; the client type just never
   * declared it, so the UI could not read it (#4504).
   *
   * On a RELAYED message this describes the hop from the last repeater, not
   * from the sender — which is why the stream only surfaces it for direct
   * messages, where it unambiguously describes the sender's link.
   */
  snr?: number;
  /**
   * Received signal strength (dBm).
   *
   * Not populated by MeshCore's message push, which carries SNR only — RSSI
   * lives on the separate LogRxData OTA feed. Declared so the UI renders it
   * automatically if a message ever does carry it, rather than silently
   * dropping the field.
   */
  rssi?: number;
  /** Hop count for a received message; null/undefined = direct or unknown (#3742). */
  hopCount?: number | null;
  /** Relay-hash chain the message traveled, comma-separated (e.g. "a3,7f,02") (#3742). */
  routePath?: string | null;
  /** Scope transport code: 0 = sent unscoped, >0 = scoped, null/undefined = no info (#3742 Ph2). */
  scopeCode?: number | null;
  /** Region name resolved from the scope code; null = unscoped or unknown scope (#3742 Ph2). */
  scopeName?: string | null;
  /** Wire sender_timestamp (epoch seconds). Set on every row stored since
   *  reactions (#5759); before that only on our own channel sends (#5512).
   *  Absent on older rows; an own channel send without it can't be resent. */
  senderTimestamp?: number;
  /** Set when this own channel send went out under an override sender name (#6282). */
  senderNameOverride?: string | null;
  /** Reactions (#5759). Set = this row is a reaction and `text` equals it. */
  reactionEmoji?: string | null;
  /** Wire format the reaction arrived in (`mc1-channel`, `mc1-dm`, `mco-v3`, …). */
  reactionFormat?: string | null;
  /** Client-only: this reaction row is the optimistic copy, not yet confirmed by the server (#5762). */
  reactionPending?: boolean;
  /** Id of the message reacted to. Null/absent on a reaction row = unmatched. */
  reactionTargetId?: string | null;
  /** Sender the reaction names (MC1 channel form only). */
  reactionTargetSender?: string | null;
  /** Hash the reaction names its target by. */
  reactionTargetHash?: string | null;
  /** The reaction as it came off the wire. */
  reactionRawText?: string | null;
  /** User resends so far (#5512). */
  resendCount?: number;
  /** When (ms) the latest resend of any kind went out (#5512). */
  lastResendAt?: number;
  /** True while the automated echo-miss retry (#3979) is armed (#5512). */
  autoRetryPending?: boolean;
  /** How many CoreScope observers heard this own send (#7015). */
  observerReport?: MeshCoreObserverReport | null;
  /** MeshCore packet hash (16 uppercase hex) of the received frame, when matched
   *  (#5357). Live events only — not persisted, so absent on reloaded history. */
  packetHash?: string;
  /**
   * Ignore / Block (#5408): set by the server when this message matches an
   * entry on the CURRENT lists (read routes), or on the live socket copy of an
   * ignored message. The stream collapses runs of these.
   */
  filtered?: 'ignore' | 'block';
  /**
   * Live socket copy only (#6579): an old room post pulled again by "Clear
   * stored posts & re-sync". Shown, but plays no sound.
   */
  resynced?: boolean;
  /**
   * MeshMonitor's own wall clock (ms) at the moment this message was created or
   * observed — NOT the sender's clock.
   *
   * `timestamp` cannot order messages reliably: a received message takes its
   * time from the wire's `sender_timestamp`, which MeshCore carries in whole
   * SECONDS, while a locally-sent message is stamped `Date.now()` to the
   * millisecond. An auto-responder replying inside the same second therefore
   * sorted BEFORE the message that triggered it — observed in the field: the
   * trigger stamped …213050, the reply stamped …213000 despite arriving 1.4s
   * later.
   *
   * Since #5973, DMs and channel messages both SORT and DISPLAY by this
   * clock; the sender's offset from it shows beside the time. Room posts
   * keep `timestamp` (a room replays its backlog on login), with this as the
   * tie-break. See `utils/meshcoreMessageTime.ts` and `../messageOrder.ts`.
   *
   * Optional: reloaded rows carry the DB `createdAt` here; rows from before
   * either existed fall back to `timestamp`.
   */
  receivedAt?: number;
}

export interface ConnectionStatus {
  connected: boolean;
  /** Outbound reactions switch for this source (#5762); absent on older servers. */
  reactionsOutboundEnabled?: boolean;
  deviceType: number;
  deviceTypeName: string;
  config: {
    connectionType: string;
    serialPort?: string;
    tcpHost?: string;
    tcpPort?: number;
  } | null;
  /** The device's real key: a Repeater's `localNode.publicKey` is a placeholder. Absent on older servers. */
  publicKey?: string | null;
  localNode: MeshCoreNode | null;
}

/** A row in the global MeshCore saved-regions catalog (#3770). */
export interface SavedRegion {
  id: number;
  name: string;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Why the last scheduled room sync failed. Mirrors the server-side
 *  `RoomSyncFailureReason`: `rejected` is the room server refusing the
 *  password outright, `no_reply` is a login that went unanswered. */
export type RoomSyncFailureReason = 'rejected' | 'no_reply';

/** Live progress of a tracked MeshCore login (#5400). Mirrors the server's
 *  `LoginProgressSnapshot` (src/server/services/meshcoreLoginProgress.ts). */
export interface MeshCoreLoginProgressSnapshot {
  requestId: string;
  phase: 'starting' | 'sending' | 'waiting' | 'retrying' | 'done';
  attempt: number;
  maxAttempts: number;
  waitMs: number | null;
  waitRemainingMs: number | null;
  cancelRequested: boolean;
  outcome: 'ok' | 'rejected' | 'no_reply' | 'not_on_device' | 'cancelled' | null;
}

/** Optional per-call tracking for a login (#5400): pass a fresh `requestId`
 *  to read progress / cancel it while the POST is open. */
export interface MeshCoreLoginCallOptions {
  requestId?: string;
}

export interface RoomSyncConfig {
  enabled: boolean;
  intervalMinutes: number;
  /** Consecutive failed scheduled syncs; 0 once one succeeds. */
  failureCount: number;
  lastError: RoomSyncFailureReason | null;
  /** Last "Clear stored posts & re-sync" (epoch ms), or null (#6579). */
  lastClearAt?: number | null;
  /** Cooldown between two clears of one room, from the server (#6579). */
  clearCooldownMs?: number;
}

/** Result of "Clear stored posts & re-sync" (#6579). */
export type ClearRoomPostsResult =
  | { success: true; deleted: number; resyncQueued: boolean; clearedAt: number; nextAllowedAt: number }
  | { success: false; error: string; code?: string; retryAfterSeconds?: number };

/** Response of `addContactToDevice` (#5349). `code` is the server's machine
 *  code on failure — `CONTACT_TABLE_FULL_CONFIRM` means "ask the user, then
 *  retry with confirmFull". */
export interface AddContactToDeviceResponse {
  success: boolean;
  status?: string;
  code?: string;
  error?: string;
  count?: number;
  maxContacts?: number | null;
  evicted?: string[];
}

/** Body for `setNodePositionOverride` (#5842), same fields as the Meshtastic modal. */
export interface MeshCorePositionOverrideInput {
  enabled: boolean;
  latitude?: number;
  longitude?: number;
  altitude?: number;
  isPrivate?: boolean;
}

/** Per-source sender-name override policy (#6282). */
export interface SenderNamePolicy {
  enabled: boolean;
  allowedNames: string[];
}

/** Sender names a sender may pick for a channel send (#6341 P4). */
export interface UsableSenderNames {
  enabled: boolean;
  allowedNames: string[];
  firmwareSupported: boolean;
}

export interface MeshCoreActions {
  connect: () => Promise<boolean>;
  disconnect: () => Promise<void>;
  refreshContacts: () => Promise<void>;
  /** Clear the cached forwarding route ("out_path") for a contact so the next
   *  send re-discovers the route via flooding. Resolves `true` when the device
   *  ACKed the reset; `false` for any error (permission, unknown contact,
   *  source not Companion, network). */
  resetContactPath: (publicKey: string) => Promise<boolean>;
  /** Broadcast the device's saved advert for a contact as a zero-hop frame so
   *  nearby nodes can add this contact themselves. Wraps CMD_SHARE_CONTACT.
   *  Resolves `{ ok: true }` on ACK; on failure `ok` is false and `error`
   *  carries the server's actionable reason. */
  shareContact: (publicKey: string) => Promise<{ ok: boolean; error?: string }>;
  /** Manually push a forwarding route into the device's contact record.
   *  `outPath` is a comma-separated hex chain ("a3,7f,02"); empty string
   *  sets a zero-hop direct path. Requires nodes:write. */
  setContactOutPath: (publicKey: string, outPath: string, hashBytes?: 1 | 2 | 3) => Promise<boolean>;
  /** Suggest a DM path to a contact from stored evidence (#6634). Null on any failure. */
  suggestContactPath: (publicKey: string) => Promise<PathSuggestion | null>;
  /** Send a trace-path diagnostic along the contact's cached forwarding
   *  route and return per-hop SNR data. Resolves `null` on failure. */
  traceContactPath: (publicKey: string, opts?: { autoReturn?: boolean }) => Promise<TracePathResult | TracePathTimeout | null>;
  /** Zero-hop ping (#4393) — trace along a synthetic one-hop path built from
   *  the target's own key hash, bypassing any cached route. A reply proves the
   *  node is in direct RF range. Requires nodes:write. */
  pingContactZeroHop: (publicKey: string) => Promise<ZeroHopPingResult>;
  /** Flood a path-discovery request to the contact. The device sends a
   *  lightweight telemetry request via flood; when the contact replies,
   *  the PATH return mechanism establishes the forwarding route. The path
   *  update arrives asynchronously — this resolves with the wait budget
   *  when the flood was accepted, or `null` on failure. */
  discoverContactPath: (publicKey: string) => Promise<DiscoverPathStart | null>;
  /** Active node discovery; resolves with responder counts, or null on error. */
  discoverNodes: (mode: 'nearby' | 'repeaters' | 'sensors') => Promise<{ returned: number; newCount: number; nodes: DiscoveredNode[] } | null>;
  /** Whether this node answers inbound discovery requests (is discoverable). */
  getDiscoverable: () => Promise<boolean>;
  /** Enable/disable answering inbound discovery requests. */
  setDiscoverable: (enabled: boolean) => Promise<boolean>;
  /** Read the per-source default MeshCore region/scope ('' = unscoped) (#3667). */
  getDefaultScope: () => Promise<string>;
  /** Set the per-source default region/scope. Returns the normalized value, or null on error. */
  setDefaultScope: (scope: string) => Promise<string | null>;
  /** Read the per-source sender-name override policy (#6282). Null on error. */
  getSenderNamePolicy: () => Promise<SenderNamePolicy | null>;
  /** Replace the per-source sender-name override policy. Returns the stored policy, or null on error. */
  /** GET sender-names: names usable on a channel send; null when unreadable (no grant, error). */
  fetchUsableSenderNames: () => Promise<UsableSenderNames | null>;
  setSenderNamePolicy: (policy: SenderNamePolicy) => Promise<SenderNamePolicy | null>;
  /** Read the per-source default MeshCore path hash size (1/2/3 bytes) (#4945). */
  getDefaultPathHashSize: () => Promise<1 | 2 | 3>;
  /** Set the per-source default path hash size. Returns the applied value, or null on error. */
  setDefaultPathHashSize: (size: 1 | 2 | 3) => Promise<1 | 2 | 3 | null>;
  /** Discover region/scope names served by nearby repeaters (#3667 phase 3). */
  discoverRegions: () => Promise<{ regions: string[]; perRepeater: Array<{ publicKey: string; name: string; regions: string[] }>; noZeroHopRepeaters?: boolean } | null>;
  /** Refresh the global saved-regions catalog (#3770). Returns the list, or null on error. */
  fetchSavedRegions: () => Promise<SavedRegion[] | null>;
  /** Save a region name to the global catalog (#3770). Returns the saved row, or null on error. */
  addSavedRegion: (name: string, note?: string | null) => Promise<SavedRegion | null>;
  /** Delete a saved region from the global catalog by id (#3770). Returns true on success. */
  deleteSavedRegion: (id: number) => Promise<boolean>;
  /** Remove a contact from the device's contact list. Resolves `true` when
   *  the device ACKed the removal; `false` for any error. */
  removeContact: (publicKey: string) => Promise<boolean>;
  /** Add a node to the companion radio's own contact list so the radio can
   *  log in to / query / message it (#5349). Local write, no airtime. */
  addContactToDevice: (publicKey: string, confirmFull?: boolean) => Promise<AddContactToDeviceResponse>;
  /** Toggle the favorite flag for a node (issue #3588). Persists the local
   *  favorite (which pins the node to the top of the list) and, for a
   *  connected Companion source, also sets the firmware favourite bit so the
   *  contact is protected from contact-table eviction (#4838). Resolves `true`
   *  on success. */
  setNodeFavorite: (publicKey: string, isFavorite: boolean) => Promise<boolean>;
  /** Allow or stop a contact running CLI commands on this radio (contact flag
   *  0x10, fw 1.18.0+, #5867). Resolves the error text on failure, else null. */
  setContactRemoteCli: (publicKey: string, allowed: boolean) => Promise<string | null>;
  /** Set (enabled) or clear (disabled) a contact's location override (#5842).
   *  MeshMonitor-only, no airtime. Reloads the snapshot so every view picks
   *  up the new position. Rejects with the server's message on failure. */
  setNodePositionOverride: (publicKey: string, data: MeshCorePositionOverrideInput) => Promise<void>;
  /** Export a contact as a signed advert blob for sharing. Pass 'self' to
   *  export the local node's identity. Returns the raw bytes or null. */
  exportContact: (
    publicKey: string,
    opts?: { quiet?: boolean; onError?: (message: string) => void },
  ) => Promise<number[] | null>;
  /** Import a contact from a signed advert blob. Refreshes contacts on
   *  success. */
  importContact: (advertBytes: number[]) => Promise<boolean>;
  /** Import a contact from a MeshCore One contact-share token
   *  `<PUBKEYHEX:type:name>` into the companion radio (#6370). Same response
   *  shape as `addContactToDevice`: `CONTACT_TABLE_FULL_CONFIRM` means ask,
   *  then retry with `confirmFull`. Refreshes contacts on success. */
  importContactToken: (token: string, confirmFull?: boolean) => Promise<AddContactToDeviceResponse>;
  /** Sync the device's RTC to the server's current time. */
  syncDeviceTime: () => Promise<boolean>;
  /** Query the neighbour list from a remote repeater. */
  getNeighbours: (publicKey: string, opts?: { count?: number; offset?: number; orderBy?: number }) => Promise<{
    total: number;
    neighbours: { publicKeyPrefix: string; heardSecondsAgo: number; snr: number }[];
  } | null>;
  /** Read a Repeater's settings over its serial CLI (#6255 P9). Null on failure. */
  getRepeaterSettings: () => Promise<RepeaterSettingsSnapshot | null>;
  /** Save changed Repeater settings. Returns per-key results, or null on a request failure. */
  saveRepeaterSettings: (patch: RepeaterSettingsPatch) => Promise<RepeaterSaveResponse | null>;
  /** Read settings groups from a remote Repeater / Room Server over RF (#6256 P10). */
  readRemoteSettings: (publicKey: string, groups: RemoteSettingsGroup[]) => Promise<RemoteSettingsResult<RemoteSettingsReadData>>;
  /** Save changed settings on a remote Repeater / Room Server over RF (#6256 P10). */
  saveRemoteSettings: (publicKey: string, patch: RepeaterSettingsPatch) => Promise<RemoteSettingsResult<RepeaterSaveResponse>>;
  /** Power the device off until it is power-cycled. Admin only; destructive. */
  powerOffDevice: (opts?: { confirm?: boolean }) => Promise<boolean>;
  /** Reboot the locally connected device. Destructive — requires confirm flow. */
  rebootDevice: (opts?: { confirm?: boolean }) => Promise<boolean>;
  /** Read the BLE pairing PIN (0 = firmware default). Null on failure. P8a #6257. */
  getBlePin: () => Promise<number | null>;
  /** Set the BLE PIN (0 or 100000-999999). Applies after the next reboot. */
  setBlePin: (pin: number) => Promise<boolean>;
  /** Turn extra ACKs on received DMs on (1) or off (0). */
  setMultiAcks: (value: 0 | 1) => Promise<boolean>;
  /** Factory-reset the Companion. Destructive: the device wipes itself and reboots. */
  factoryReset: (opts?: { confirm?: boolean }) => Promise<boolean>;
  /** Export the device's Ed25519 private key as a hex string for backup. */
  exportPrivateKey: () => Promise<string | null>;
  /** Import an Ed25519 private key onto the device. Destructive — replaces identity. */
  importPrivateKey: (hexKey: string, opts?: { confirm?: boolean }) => Promise<boolean>;
  /** Send a self-advert. `zero_hop` = nearby only; `flood` = whole mesh (costly). */
  sendAdvert: (mode: MeshCoreAdvertMode) => Promise<void>;
  /** Send a message. `scope` is an optional one-off region/scope override
   *  (#3701) for THIS send only — it is not persisted to the channel; the next
   *  send re-asserts the channel/default scope. Omit (or pass `undefined`) for
   *  the normal channel/default resolution. */
  sendMessage: (text: string, toPublicKey?: string, channelIdx?: number, scope?: string | null, senderName?: string) => Promise<boolean>;
  /** Send an emoji reaction to a message (#5762). Shows an optimistic chip at once;
   *  resolves `true` when the server sent it. */
  sendReaction: (target: MeshCoreMessage, emoji: string) => Promise<boolean>;
  /** Re-read the connection status now (resolves `connected`). */
  refreshStatus: () => Promise<boolean>;
  /** Delete a single stored message by id (#3981). Resolves `true` on success. */
  deleteMessage: (id: string) => Promise<boolean>;
  /** Resend a channel message no repeater relayed (#5512). Resolves the new
   *  resend state on success, null on refusal (the error is set). */
  resendMessage: (id: string) => Promise<{ resendCount: number; lastResendAt: number } | null>;
  /** Clear a whole DM conversation with a peer (by pubkey/prefix) (#3981). */
  clearConversation: (publicKey: string) => Promise<boolean>;
  /** Clear every message on a channel index (#3981). */
  clearChannelMessages: (channelIdx: number) => Promise<boolean>;
  /** Purge every MeshCore message (channel + DM) for this source (#3981). */
  purgeAllMessages: () => Promise<boolean>;
  /** Load a peer's DM backlog from the server (#6186), independent of the
   *  shared 100-message window. Prefix-aware peer match; `offset` pages older. */
  fetchDmMessages: (publicKey: string, opts?: { limit?: number; offset?: number }) => Promise<{ messages: MeshCoreMessage[]; hasMore: boolean }>;
  /** DM threads with stored history + their latest DM time (#6186), from a
   *  server query rather than the live window. */
  fetchDmPeers: () => Promise<Array<{ publicKey: string; lastMessageAt: number }>>;
  /** Load a room's post backlog from the server (#6186). Sender-time order;
   *  `offset` pages older. */
  fetchRoomMessages: (publicKey: string, opts?: { limit?: number; offset?: number }) => Promise<{ messages: MeshCoreMessage[]; hasMore: boolean }>;
  /** Per-room post count + latest-post time (#6186), from a server query. */
  fetchRoomStats: () => Promise<Array<{ roomPublicKey: string; count: number; latest: number; latestReceivedAt: number }>>;
  setDeviceName: (name: string) => Promise<boolean>;
  setRadioParams: (params: { freq: number; bw: number; sf: number; cr: number }) => Promise<boolean>;
  setTxPower: (power: number) => Promise<boolean>;
  setCoords: (lat: number, lon: number) => Promise<boolean>;
  setAdvertLocPolicy: (policy: number) => Promise<boolean>;
  setTelemetryModeBase: (mode: TelemetryMode) => Promise<boolean>;
  setTelemetryModeLoc: (mode: TelemetryMode) => Promise<boolean>;
  setTelemetryModeEnv: (mode: TelemetryMode) => Promise<boolean>;
  refreshAll: () => Promise<void>;
  clearError: () => void;

  // ----- MeshCore remote administration -----
  /** Log in to a remote node. Pass `rememberPassword: true` to persist the
   *  password server-side (encrypted) for use across server restarts —
   *  see {@link getRemoteAdminCapability}. Returns the route's JSON
   *  response so the caller can react to `persisted` and credential errors. */
  loginRemote: (
    publicKey: string,
    password: string,
    rememberPassword?: boolean,
    opts?: MeshCoreLoginCallOptions,
  ) => Promise<{ success: boolean; persisted?: boolean; error?: string; code?: string; reason?: string; cancelled?: boolean; attempts?: number; role?: MeshCoreLoginRole | null }>;
  /** Send a CLI command to a remote node and await its single-packet reply.
   *  Resolves the reply text + elapsedMs on success; `error` carries the
   *  human message for any failure (timeouts, send rejections). */
  sendCliCommand: (
    publicKey: string,
    command: string,
    opts?: { timeoutMs?: number; confirm?: boolean },
  ) => Promise<{ ok: true; reply: string; elapsedMs: number } | { ok: false; error: string; code?: string; status?: number }>;
  /** Query the credential-persistence capability for this source. Returns
   *  `canRemember=false` when SESSION_SECRET is auto-generated (along with a
   *  human-readable reason), plus:
   *    - `rotated`: stored credentials whose envelope no longer decrypts
   *      under the current SESSION_SECRET (they need re-entry).
   *    - `stored`: stored credentials that DO decrypt — used by the
   *      console to decide whether to attempt silent auto-login on mount. */
  getRemoteAdminCapability: () => Promise<
    | {
        canRemember: boolean;
        reason?: string;
        rotatedCount: number;
        rotated: Array<{ publicKey: string; name: string | null }>;
        stored: Array<{ publicKey: string; name: string | null }>;
      }
    | null
  >;
  /** Attempt to log in to a remote node using a previously-saved
   *  credential. Returns the route's JSON response so the caller can
   *  branch on `code` (NO_STORED_CREDENTIAL, CREDENTIAL_KEY_ROTATED,
   *  STORED_CREDENTIAL_REJECTED) and fall back to the password modal. */
  loginRemoteWithSaved: (
    publicKey: string,
    opts?: MeshCoreLoginCallOptions,
  ) => Promise<{ success: boolean; usedStored?: boolean; error?: string; code?: string; reason?: string; cancelled?: boolean; attempts?: number; role?: MeshCoreLoginRole | null }>;
  /** Progress of a login started with `opts.requestId` (#5400). Null when
   *  unknown (not started yet, expired, or not ours). No radio traffic. */
  getLoginProgress: (requestId: string) => Promise<MeshCoreLoginProgressSnapshot | null>;
  /** Ask a tracked login to stop sending further attempts (#5400). A packet
   *  already on the air cannot be recalled; a late reply is ignored. */
  cancelLogin: (requestId: string) => Promise<boolean>;
  /** Start a paged read of a repeater's whole neighbour table (#5413). Returns
   *  at once; poll `getNeighboursFetchProgress` for pages as they arrive. */
  startNeighboursFetch: MeshCoreNeighboursFetchActions['startNeighboursFetch'];
  /** Progress of a paged neighbour fetch (#5413). Null when unknown. No radio traffic. */
  getNeighboursFetchProgress: MeshCoreNeighboursFetchActions['getNeighboursFetchProgress'];
  /** Stop a paged neighbour fetch after the page in flight (#5413). */
  cancelNeighboursFetch: MeshCoreNeighboursFetchActions['cancelNeighboursFetch'];
  /** Send a CLI command to the LOCALLY connected MeshCore node (the one
   *  this source is bound to). For Repeater / Room Server firmware this
   *  drives the device's native text CLI; for Companion firmware a small
   *  synthetic CLI interpreter on the server handles ver / stats / clock
   *  / advert. Reuses the same danger-confirm flow as `sendCliCommand`. */
  sendLocalCliCommand: (
    command: string,
    opts?: { timeoutMs?: number; confirm?: boolean },
  ) => Promise<{ ok: true; reply: string; elapsedMs: number } | { ok: false; error: string; code?: string; status?: number }>;
  /** Forget the saved admin password for a remote node. No-op when none is
   *  saved; resolves `true` on success. */
  forgetRemoteCredential: (publicKey: string) => Promise<boolean>;
  /** Is there a remembered login to this node the console can resume
   *  (#5785)? Server/DB lookup only, no radio traffic. Null on error. */
  getRemoteAdminSession: (publicKey: string) => Promise<MeshCoreRemoteAdminSession | null>;
  /** "Log out" (#5785): forget the remembered session. Sends nothing to the
   *  node; the next use logs in again. Resolves `true` on success. */
  logoutRemote: (publicKey: string) => Promise<boolean>;
  /** Fetch typed status from a remote node (SendStatusReq → StatusResponse).
   *  Populated fields depend on the remote's role: Repeater / Room Server
   *  return the full counter set; Companion firmware returns only battery
   *  and uptime. Returns null on any error so the panel can render an
   *  "unavailable" state without a thrown promise. */
  getRemoteStatus: (publicKey: string) => Promise<MeshCoreRemoteStatus | null>;

  // ----- Room server -----
  /** Login to a room server. Password may be empty for guest access. */
  loginRoom: (publicKey: string, password: string, rememberPassword?: boolean, opts?: MeshCoreLoginCallOptions) => Promise<{ success: boolean; persisted?: boolean; syncReenabled?: boolean; error?: string; code?: string; reason?: RoomSyncFailureReason; cancelled?: boolean }>;
  /** Login to a room server using a previously saved credential. `reason`
   *  separates a password the room server actively refused from one whose
   *  login simply went unanswered. */
  loginRoomWithSaved: (publicKey: string, opts?: MeshCoreLoginCallOptions) => Promise<{ success: boolean; usedStored?: boolean; syncReenabled?: boolean; error?: string; code?: string; reason?: RoomSyncFailureReason; cancelled?: boolean }>;
  /** Room servers this source is logged in to right now, from the server —
   *  including logins made by Room Sync (#6673). Null on error. */
  getLoggedInRooms?: () => Promise<string[] | null>;
  /** Send a text post to a room server. */
  sendRoomPost: (roomPublicKey: string, text: string) => Promise<boolean>;
  /** Get room credential info for this source. */
  getRoomCredentials: () => Promise<{ canRemember: boolean; stored: Array<{ publicKey: string }> } | null>;
  /** Forget the saved password for a room server (also turns its auto-sync off). */
  forgetRoomCredential: (publicKey: string) => Promise<boolean>;
  /** Configure periodic room sync. */
  setRoomSyncConfig: (publicKey: string, enabled: boolean, intervalMinutes?: number) => Promise<boolean>;
  /** Get current room sync config. */
  getRoomSyncConfig: (publicKey: string) => Promise<RoomSyncConfig | null>;
  /** Clear this room's stored posts and reset the radio's sync cursor (#6579). */
  clearRoomPosts: (publicKey: string) => Promise<ClearRoomPostsResult>;
}

/**
 * Typed status snapshot returned by `getRemoteStatus`. Mirrors the
 * server-side `MeshCoreStatus` in src/server/meshcoreManager.ts; defined
 * separately here so the frontend doesn't pull in server-only modules.
 */
/** A remembered remote-admin login (#5785), from GET /admin/session/:pk. */
export interface MeshCoreRemoteAdminSession {
  /** True when the console can resume it: recorded by the companion that is
   *  connected now. */
  active: boolean;
  /** Epoch ms of the login, or null when nothing is remembered. */
  loggedInAt: number | null;
  /** The node's admin flag from the login reply; null when it did not say. */
  isAdmin: boolean | null;
  /** Why not active: nothing remembered, another radio, or not connected. */
  reason?: 'none' | 'other_radio' | 'not_connected';
  /** A blank-password login by this companion was confirmed as admin (#6939). */
  aclLogin?: boolean;
}

export interface MeshCoreRemoteStatus {
  batteryMv?: number;
  uptimeSecs?: number;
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
  /** Total receive air time in seconds. Repeater firmware >= v1.8 only (#5125). */
  rxAirTimeSecs?: number;
  /** RadioLib CRC/receive error count. Repeater firmware >= v1.12 only (#5125). */
  recvErrors?: number;
  txPower?: number;
  radioFreq?: number;
  radioBw?: number;
  radioSf?: number;
  radioCr?: number;
}

export interface UseMeshCoreState {
  status: ConnectionStatus | null;
  nodes: MeshCoreNode[];
  contacts: MeshCoreContact[];
  messages: MeshCoreMessage[];
  /** Reaction id → target id for reactions resolved since load (#5759). */
  reactionResolutions: Record<string, string>;
  loading: boolean;
  /**
   * True once the first contacts/nodes snapshot fetch has resolved (success
   * or failure). False only before that — unlike `loading`, this does not
   * flip back on subsequent connect/disconnect/refresh calls. Intended for
   * "is the initial load still pending" UI (e.g. MeshCoreMap's loading
   * overlay), not general busy-state.
   */
  hasLoadedOnce: boolean;
  error: string | null;
  actions: MeshCoreActions;
}

// Per-source mode relies on push events; the poll exists only to recover from
// a missed status transition (e.g. if the socket is briefly down). 30s keeps
// network chatter low while still catching anything the events miss.
const STATUS_SAFETY_POLL_MS = 30000;

export interface UseMeshCoreOptions {
  /** Frontend basename (typically `''` or `'/meshmonitor'`). */
  baseUrl: string;
  /** Source UUID — all reads/lifecycle calls are scoped to this source. */
  sourceId: string;
  /** When false, the hook returns initial state and never polls. */
  enabled?: boolean;
}

export function useMeshCore(options: UseMeshCoreOptions): UseMeshCoreState {
  const { baseUrl, sourceId, enabled = true } = options;
  const csrfFetch = useCsrfFetch();
  const { setMeshCoreNodes } = useMapContext();
  const { state: wsState } = useWebSocketContext();
  const socket = wsState.socket;
  const { playForMessage } = useMessageSound(sourceId);
  const playForMessageRef = useRef(playForMessage);
  playForMessageRef.current = playForMessage;
  const soundedIdsRef = useRef<Set<string>>(new Set());

  const mcPrefix = `${baseUrl}/api/sources/${encodeURIComponent(sourceId)}/meshcore`;
  const sourceLifecyclePrefix = `${baseUrl}/api/sources/${encodeURIComponent(sourceId)}`;

  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [nodes, setNodes] = useState<MeshCoreNode[]>([]);
  const nodesRef = useRef<MeshCoreNode[]>([]);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  const [contacts, setContacts] = useState<MeshCoreContact[]>([]);
  const [messages, setMessages] = useState<MeshCoreMessage[]>([]);
  // Keep relay pushes even if their message has not loaded yet, and preserve
  // them across HTTP responses that were captured before the push arrived.
  const heardByRef = useRef(new Map<string, MeshCoreMessage['heardBy']>());
  useEffect(() => { heardByRef.current.clear(); }, [sourceId]);
  const withKnownHeardBy = useCallback((message: MeshCoreMessage): MeshCoreMessage => {
    const heardBy = mergeMeshCoreHeardBy(heardByRef.current.get(message.id), message.heardBy);
    if (!heardBy?.length) return message;
    heardByRef.current.set(message.id, heardBy);
    return { ...message, heardBy };
  }, []);
  // Reaction id → target id, for reactions resolved after they were stored
  // (#5759). Views that hold paged history in their own state read this map,
  // since the hook cannot patch rows it does not own.
  const [reactionResolutions, setReactionResolutions] = useState<Record<string, string>>({});
  useEffect(() => {
    setReactionResolutions({});
  }, [sourceId]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // True once the FIRST snapshot fetch (mount-time loadSnapshot below) has
  // resolved — success or failure, so a permanently-erroring source doesn't
  // block the UI forever. Distinct from `loading` (which also flips true/
  // false on every connect/disconnect/refresh) — consumers that need "is the
  // very first load still pending" (e.g. MeshCoreMap's loading overlay) want
  // this, not `loading`.
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);

  const connectedRef = useRef(false);
  // Per-source push-event bookkeeping. seqCursorRef tracks the newest message
  // timestamp seen so reconnect catch-up only asks for the gap. localNodeRef +
  // contactsRef back the contact-derived nodes list when push events arrive.
  const seqCursorRef = useRef<number>(0);
  const localNodeRef = useRef<MeshCoreNode | null>(null);
  const contactsRef = useRef<Map<string, MeshCoreContact>>(new Map());

  const { t } = useTranslation();
  const { showToast } = useToast();
  /**
   * True when the response was the Phase 1 409 (`TX_DISABLED`) raised by
   * MeshCore strict receive-only mode (#4547 Phase 1). Also raises the
   * warning toast as a side effect. Every TX-primitive action below calls
   * this in its failure branch, before the existing `setError(...)`, and
   * skips `setError` when it returns true — the toast is the user-facing
   * signal for this specific failure, so a red inline error would double up
   * with it. Automatic/background call sites (not wired through this
   * component) must guard with `receiveOnly` BEFORE ever calling the action,
   * so this helper is never reached for those paths and never raises an
   * unsolicited toast (§3.4a of the Phase 2 spec).
   */
  const reportTxDisabled = useCallback((status: number, body: unknown): boolean => {
    if (!isTxDisabledBody(status, body)) return false;
    showToast(
      t('meshcore.receive_only.blocked_toast', 'Receive-only mode is on for this MeshCore source — nothing was sent.'),
      'warning',
    );
    return true;
  }, [showToast, t]);

  /**
   * Belt-and-braces re-stamp of `isLocal` (#4438). The server already sets
   * `isLocal` on the synthetic local-node row, but a live
   * `meshcore:contact:updated` push for the local node's OWN public key
   * would overwrite that row in `contactsRef` and silently drop the flag —
   * the local node would then vanish from the age-exempt / map-centering
   * logic minutes after page load, with no user action (this failure mode
   * pre-dates #4438; it existed with the `(local)` string convention too,
   * and was unpinned by any test — see T-C3 in useMeshCore.isLocal.test.ts).
   * Re-deriving the flag here from `localNodeRef` on every write into
   * `contactsRef` makes the client's own view independent of the server
   * flag surviving a merge; the server flag remains the wire source of
   * truth for every other API consumer.
   */
  const stampLocal = useCallback((c: MeshCoreContact): MeshCoreContact => ({
    ...c,
    isLocal: c.publicKey === localNodeRef.current?.publicKey || c.isLocal === true,
  }), []);

  const contactToNode = useCallback((c: MeshCoreContact): MeshCoreNode => ({
    publicKey: c.publicKey,
    name: c.advName || c.name || 'Unknown',
    advType: c.advType ?? 0,
    lastHeard: c.lastSeen,
    rssi: c.rssi,
    snr: c.snr,
  }), []);

  const recomputeNodes = useCallback(() => {
    // MERGE the live in-memory contacts into the current node list — never
    // rebuild the list from contacts alone (#5349). `nodes` comes from the
    // snapshot's `getAllNodes()` (durable meshcore_nodes rows ∪ live
    // contacts), while `contactsRef` only mirrors the companion's contact
    // table plus pushes. Rebuilding from contacts dropped every node known
    // only from the DB on the first contact/local-node push (the "13 nodes,
    // then 6, then 7 until you refresh" report) and replaced DB-only fields
    // (favorite, battery, advType, name) with contact defaults.
    setNodes(prev => {
      const prevByKey = new Map(prev.map(n => [n.publicKey, n]));
      const merged: MeshCoreNode[] = [];
      const covered = new Set<string>();
      const local = localNodeRef.current;
      if (local) {
        const base = prevByKey.get(local.publicKey);
        merged.push(base ? { ...base, ...local } : local);
        covered.add(local.publicKey);
      }
      for (const c of contactsRef.current.values()) {
        const base = prevByKey.get(c.publicKey);
        const live = contactToNode(c);
        merged.push({
          ...base,
          ...live,
          // A re-discovered node returns from the device with an empty
          // adv_name (discovery responses carry only key+type), so keep the
          // prior real name rather than regressing it to "Unknown".
          name: live.name !== 'Unknown' ? live.name : (base?.name || live.name),
          // An advert that carried no type must not erase a known type
          // (e.g. the DB says repeater) — only a real value overrides.
          advType: c.advType ?? base?.advType ?? 0,
          lastHeard: live.lastHeard ?? base?.lastHeard,
          rssi: live.rssi ?? base?.rssi,
          snr: live.snr ?? base?.snr,
          // Favorites live server-side (issue #3588), not on contacts.
          isFavorite: base?.isFavorite,
        });
        covered.add(c.publicKey);
      }
      // Keep every row the snapshot knew about that no contact covers — the
      // DB-only nodes (not in the companion's contact table).
      for (const n of prev) {
        if (!covered.has(n.publicKey)) merged.push(n);
      }
      return merged;
    });
  }, [contactToNode]);

  const fetchStatus = useCallback(async (): Promise<boolean> => {
    if (!enabled) return false;
    try {
      const response = await csrfFetch(`${mcPrefix}/status`);
      const data = await parseJsonResponse(response);
      if (data.success) {
        setStatus(data.data);
        return data.data.connected ?? false;
      }
    } catch (_err) {
      console.error('Failed to fetch meshcore status:', _err);
    }
    return false;
  }, [enabled, mcPrefix, csrfFetch]);

  const fetchMessages = useCallback(async () => {
    if (!enabled) return;
    try {
      const response = await csrfFetch(`${mcPrefix}/messages?limit=100`);
      const data = await parseJsonResponse(response);
      if (data.success) setMessages((data.data ?? []).map(withKnownHeardBy));
    } catch (_err) {
      console.error('Failed to fetch meshcore messages:', _err);
    }
  }, [enabled, mcPrefix, csrfFetch, withKnownHeardBy]);

  // Single-call initial load. Returns status, contacts, nodes, messages and
  // a seqCursor (newest message timestamp) for reconnect catch-up. Replaces
  // three separate HTTP fetches at mount.
  const loadSnapshot = useCallback(async (): Promise<boolean> => {
    if (!enabled) return false;
    try {
      const response = await csrfFetch(`${mcPrefix}/snapshot`);
      const data = await parseJsonResponse(response);
      if (!data.success) return false;
      const snap = data.data;
      setStatus(snap.status ?? null);
      localNodeRef.current = snap.status?.localNode ?? null;
      const stampedContacts = ((snap.contacts ?? []) as MeshCoreContact[]).map(stampLocal);
      contactsRef.current = new Map(stampedContacts.map((c) => [c.publicKey, c]));
      setContacts(stampedContacts);
      setNodes(snap.nodes ?? []);
      setMessages((snap.messages ?? []).map(withKnownHeardBy));
      seqCursorRef.current = snap.seqCursor ?? 0;
      setMeshCoreNodes(mapContactsToNodes(stampedContacts));
      return snap.status?.connected ?? false;
    } catch (_err) {
      console.error('Failed to load meshcore snapshot:', _err);
      return false;
    }
  }, [enabled, mcPrefix, csrfFetch, setMeshCoreNodes, stampLocal, withKnownHeardBy]);

  useEffect(() => {
    connectedRef.current = status?.connected ?? false;
  }, [status?.connected]);

  useEffect(() => {
    if (!enabled) {
      // No fetch will run while disabled — don't leave a loading-overlay
      // consumer waiting forever for a snapshot that will never come.
      setHasLoadedOnce(true);
      return;
    }
    // Snapshot on mount, then 30s status-only safety poll. Live updates ride
    // in over Socket.io (see the push-events effect below).
    let cancelled = false;
    void loadSnapshot().finally(() => {
      if (!cancelled) setHasLoadedOnce(true);
    });
    const interval = setInterval(() => { void fetchStatus(); }, STATUS_SAFETY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [enabled, loadSnapshot, fetchStatus]);

  // Push events — join the per-source room, subscribe to MeshCore events,
  // and run a seq-cursor catch-up on reconnect.
  useEffect(() => {
    if (!enabled || !sourceId || !socket) return;

    const joinRoom = () => {
      socket.emit('join-source', sourceId);
    };
    if (socket.connected) joinRoom();
    socket.on('connect', joinRoom);

    const ackTimers = new Map<number, NodeJS.Timeout>();

    const startAckTimeout = (ackCrc: number, timeoutMs: number) => {
      if (ackTimers.has(ackCrc)) return;
      const timer = setTimeout(() => {
        ackTimers.delete(ackCrc);
        setMessages(prev => prev.map(m =>
          m.expectedAckCrc === ackCrc && m.deliveryStatus === 'sent'
            ? { ...m, deliveryStatus: 'failed' as const }
            : m,
        ));
      }, timeoutMs + 5000);
      ackTimers.set(ackCrc, timer);
    };

    const onMessage = (msg: MeshCoreMessageEvent) => {
      // Live message sound (P11 S9): once per message id; own, reaction and
      // ignored/blocked messages stay silent.
      if (!soundedIdsRef.current.has(msg.id)) {
        soundedIdsRef.current.add(msg.id);
        if (soundedIdsRef.current.size > 500) {
          soundedIdsRef.current.delete(soundedIdsRef.current.values().next().value as string);
        }
        // Mutes are stored under the canonical full key; a DM may arrive with a 12-hex prefix.
        const args = meshcoreSoundArgs(msg as MeshCoreMessage, localNodeRef.current?.publicKey, (k) =>
          canonicalizePeerKey(k, Array.from(contactsRef.current.values())));
        if (args) playForMessageRef.current(args);
      }
      setMessages(prev => {
        if (prev.some(m => m.id === msg.id)) return prev;
        // The server now stamps the ack state on the row (#5682); the CRC
        // check stays for an older server that sends none.
        const enriched: MeshCoreMessage = !msg.deliveryStatus && msg.expectedAckCrc
          ? { ...msg, deliveryStatus: 'sent' as const }
          : msg;
        if (enriched.expectedAckCrc && enriched.estTimeout) {
          startAckTimeout(enriched.expectedAckCrc, enriched.estTimeout);
        }
        return [...prev, withKnownHeardBy(enriched)];
      });
      if (msg.timestamp > seqCursorRef.current) seqCursorRef.current = msg.timestamp;
    };

    const onContactUpdated = (evt: MeshCoreContactUpdateEvent) => {
      if (evt.sourceId !== sourceId) return;
      const c = stampLocal(evt.contact as MeshCoreContact);
      contactsRef.current.set(c.publicKey, c);
      const next = Array.from(contactsRef.current.values());
      setContacts(next);
      setMeshCoreNodes(mapContactsToNodes(next));
      recomputeNodes();
    };

    const onStatusUpdated = (evt: MeshCoreStatusUpdateEvent) => {
      if (evt.sourceId !== sourceId) return;
      setStatus(prev => {
        if (!prev) {
          return {
            connected: evt.connected,
            deviceType: 0,
            deviceTypeName: '',
            config: null,
            localNode: (evt.node as MeshCoreNode | null) ?? null,
          };
        }
        return {
          ...prev,
          connected: evt.connected,
          localNode: (evt.node as MeshCoreNode | null) ?? prev.localNode,
        };
      });
      if (evt.node) localNodeRef.current = evt.node as MeshCoreNode;
    };

    const onLocalNodeUpdated = (evt: MeshCoreLocalNodeUpdateEvent) => {
      if (evt.sourceId !== sourceId) return;
      localNodeRef.current = evt.node as MeshCoreNode;
      setStatus(prev => (prev ? { ...prev, localNode: evt.node as MeshCoreNode } : prev));
      recomputeNodes();
    };

    // Reconnect catch-up: pull any messages newer than our cursor that the
    // socket missed while disconnected, then re-join (the 'connect' handler
    // above takes care of the actual room rejoin).
    const onReconnect = () => {
      const since = seqCursorRef.current;
      void (async () => {
        try {
          const res = await csrfFetch(`${mcPrefix}/messages?since=${since}`);
          const data = await parseJsonResponse(res);
          if (data.success && Array.isArray(data.data) && data.data.length > 0) {
            setMessages(prev => {
              const seen = new Set(prev.map(m => m.id));
              const additions = (data.data as MeshCoreMessage[]).filter(
                m => !seen.has(m.id),
              );
              if (additions.length === 0) return prev;
              for (const m of additions) {
                if (m.timestamp > seqCursorRef.current) seqCursorRef.current = m.timestamp;
              }
              return [...prev, ...additions.map(withKnownHeardBy)];
            });
          }
        } catch (_err) {
          console.error('MeshCore reconnect catch-up failed:', _err);
        }
      })();
    };

    const onSendConfirmed = (evt: { sourceId: string; ackCode: number; roundTripMs: number }) => {
      if (evt.sourceId !== sourceId) return;
      const timer = ackTimers.get(evt.ackCode);
      if (timer) {
        clearTimeout(timer);
        ackTimers.delete(evt.ackCode);
      }
      setMessages(prev => prev.map(m =>
        m.expectedAckCrc === evt.ackCode
          ? { ...m, deliveryStatus: 'delivered' as const, roundTripMs: evt.roundTripMs }
          : m,
      ));
    };

    // DM ack-timeout retry update (#3977): the server re-sent a DM on a new
    // path (same-path resend, or flood after reset) and re-points this message
    // to the new attempt's ack CRC, or marks it failed once all retries are
    // exhausted. Keep a SINGLE bubble — update the existing message in place
    // rather than appending a new one, and follow the fail timer to the new CRC.
    const onMessageUpdated = (evt: {
      sourceId: string;
      id: string;
      previousAckCrc?: number;
      expectedAckCrc?: number;
      estTimeout?: number;
      deliveryStatus?: MessageDeliveryStatus;
      resendCount?: number;
      lastResendAt?: number;
      autoRetryPending?: boolean;
      observerReport?: MeshCoreObserverReport;
    }) => {
      if (evt.sourceId !== sourceId) return;
      // Cancel the fail timer armed for the prior attempt's CRC — the new
      // attempt (or terminal status) supersedes it.
      if (evt.previousAckCrc != null) {
        const prevTimer = ackTimers.get(evt.previousAckCrc);
        if (prevTimer) {
          clearTimeout(prevTimer);
          ackTimers.delete(evt.previousAckCrc);
        }
      }
      setMessages(prev => prev.map(m => {
        if (m.id !== evt.id) return m;
        return {
          ...m,
          ...(evt.expectedAckCrc != null ? { expectedAckCrc: evt.expectedAckCrc } : {}),
          ...(evt.estTimeout != null ? { estTimeout: evt.estTimeout } : {}),
          ...(evt.deliveryStatus ? { deliveryStatus: evt.deliveryStatus } : {}),
          // Resend state (#5512).
          ...(evt.resendCount != null ? { resendCount: evt.resendCount } : {}),
          ...(evt.lastResendAt != null ? { lastResendAt: evt.lastResendAt } : {}),
          ...(evt.autoRetryPending != null ? { autoRetryPending: evt.autoRetryPending } : {}),
          ...(evt.observerReport ? { observerReport: evt.observerReport } : {}),
        };
      }));
      // Arm a fresh fail timer for the new attempt unless this was a terminal
      // status (delivered/failed).
      if (
        evt.expectedAckCrc != null &&
        evt.estTimeout != null &&
        evt.deliveryStatus !== 'failed' &&
        evt.deliveryStatus !== 'delivered'
      ) {
        startAckTimeout(evt.expectedAckCrc, evt.estTimeout);
      }
    };

    // Channel "heard repeaters" (#3700): a repeater re-flooded one of our
    // outgoing channel messages and the server correlated the self-echo. The
    // Remember the observation before updating state: the row may still be
    // loading, and an older HTTP response must not erase its relay evidence.
    const onChannelHeard = (evt: {
      sourceId: string;
      id: string;
      heardBy: Array<{ hash: string; name?: string | null; snr?: number | null; hops?: number | null }>;
    }) => {
      if (evt.sourceId !== sourceId) return;
      const heardBy = mergeMeshCoreHeardBy(heardByRef.current.get(evt.id), evt.heardBy);
      heardByRef.current.set(evt.id, heardBy);
      setMessages(prev => prev.map(m =>
        m.id === evt.id ? withKnownHeardBy(m) : m,
      ));
    };

    // Message deletion (#3981): the server broadcasts the deletion scope and
    // each client prunes its own view. Source-room filtering happens at the
    // socket layer, so (like onMessage) the payload carries no sourceId.
    const onMessagesDeleted = (evt: {
      ids?: string[];
      conversationPublicKey?: string;
      channelIdx?: number;
      all?: boolean;
    }) => {
      setMessages(prev => {
        if (evt.all) return [];
        if (evt.ids && evt.ids.length > 0) {
          const del = new Set(evt.ids);
          // A deleted message takes its reactions with it (#5759).
          return prev.filter(m => !del.has(m.id) && !(m.reactionTargetId && del.has(m.reactionTargetId)));
        }
        if (typeof evt.channelIdx === 'number') {
          const key = `channel-${evt.channelIdx}`;
          return prev.filter(m => {
            if (m.fromPublicKey === key || m.toPublicKey === key) return false;
            if (evt.channelIdx === 0 && !m.toPublicKey && !m.fromPublicKey.startsWith('channel-')) return false;
            return true;
          });
        }
        if (evt.conversationPublicKey) {
          const pk = evt.conversationPublicKey;
          const matches = (a?: string) => !!a && (a === pk || a.startsWith(pk) || pk.startsWith(a));
          return prev.filter(m => !(matches(m.fromPublicKey) || matches(m.toPublicKey)));
        }
        return prev;
      });
    };

    // A stored reaction found its target later (#5759): the dim "not seen
    // here" line becomes a chip. Source-room filtered at the socket layer.
    const onReactionResolved = (evt: { id?: string; reactionTargetId?: string }) => {
      const { id, reactionTargetId } = evt ?? {};
      if (!id || !reactionTargetId) return;
      setMessages(prev => prev.map(m => (m.id === id ? { ...m, reactionTargetId } : m)));
      setReactionResolutions(prev => (prev[id] === reactionTargetId ? prev : { ...prev, [id]: reactionTargetId }));
    };

    // On-device channel reorder (#5379): the server moved every stored
    // `channel-<idx>` reference; follow it in the messages we hold, in the
    // unread markers, and tell slot-keyed views to reload.
    const onChannelsReordered = (evt: { moves?: Array<{ from: number; to: number }> }) => {
      const moves = Array.isArray(evt?.moves) ? evt.moves : [];
      if (!sourceId || moves.length === 0) return;
      const map = slotMoveMap(moves);
      setMessages(prev => prev.map(m => {
        const from = remapChannelKey(m.fromPublicKey, map) as string;
        const to = remapChannelKey(m.toPublicKey, map);
        return from === m.fromPublicKey && to === m.toPublicKey ? m : { ...m, fromPublicKey: from, toPublicKey: to };
      }));
      remapChannelLastRead(sourceId, moves);
      // #5392's Custom display order is stored by slot too.
      remapChannelCustomOrder(sourceId, moves);
      emitChannelsReordered({ sourceId, moves });
    };

    socket.on('meshcore:message', onMessage);
    socket.on('meshcore:messages:deleted', onMessagesDeleted);
    socket.on('meshcore:reaction:resolved', onReactionResolved);
    socket.on('meshcore:channels:reordered', onChannelsReordered);
    socket.on('meshcore:contact:updated', onContactUpdated);
    socket.on('meshcore:status:updated', onStatusUpdated);
    socket.on('meshcore:local-node:updated', onLocalNodeUpdated);
    socket.on('meshcore:send-confirmed', onSendConfirmed);
    socket.on('meshcore:message:updated', onMessageUpdated);
    socket.on('meshcore:channel-heard', onChannelHeard);
    socket.io.on('reconnect', onReconnect);

    return () => {
      for (const timer of ackTimers.values()) clearTimeout(timer);
      ackTimers.clear();
      socket.off('connect', joinRoom);
      socket.off('meshcore:message', onMessage);
      socket.off('meshcore:messages:deleted', onMessagesDeleted);
      socket.off('meshcore:reaction:resolved', onReactionResolved);
      socket.off('meshcore:channels:reordered', onChannelsReordered);
      socket.off('meshcore:contact:updated', onContactUpdated);
      socket.off('meshcore:status:updated', onStatusUpdated);
      socket.off('meshcore:local-node:updated', onLocalNodeUpdated);
      socket.off('meshcore:send-confirmed', onSendConfirmed);
      socket.off('meshcore:message:updated', onMessageUpdated);
      socket.off('meshcore:channel-heard', onChannelHeard);
      socket.io.off('reconnect', onReconnect);
    };
  }, [enabled, sourceId, socket, mcPrefix, csrfFetch, setMeshCoreNodes, recomputeNodes, stampLocal, withKnownHeardBy]);

  // Ignore / Block (#5408): the ignored flag is computed by the server at read
  // time, so reload the message pool whenever this source's lists change —
  // here (a local write) or elsewhere (the socket event, re-broadcast so the
  // Channels view and the list queries follow too).
  useEffect(() => {
    if (!enabled || !sourceId) return;
    const unsubscribe = subscribeFiltersChanged((detail) => {
      if (detail.sourceId === sourceId) void fetchMessages();
    });
    const onRemoteChange = (evt: { sourceId?: string }) => {
      if (evt?.sourceId === sourceId) emitFiltersChanged({ sourceId });
    };
    socket?.on('meshcore:filters:changed', onRemoteChange);
    return () => {
      unsubscribe();
      socket?.off('meshcore:filters:changed', onRemoteChange);
    };
  }, [enabled, sourceId, socket, fetchMessages]);

  const connect = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    setError(null);
    try {
      // Connection params come from source.config; the source lifecycle
      // endpoint takes an empty body.
      const response = await csrfFetch(`${sourceLifecyclePrefix}/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        // A snapshot pull primes status/nodes/contacts/messages and the seq
        // cursor in one round trip; live updates then ride on sockets.
        await loadSnapshot();
        return true;
      }
      setError(data.error || 'Connection failed');
      return false;
    } catch (_err) {
      setError('Connection error');
      return false;
    } finally {
      setLoading(false);
    }
  }, [sourceLifecyclePrefix, csrfFetch, loadSnapshot]);

  const disconnect = useCallback(async () => {
    setLoading(true);
    try {
      await csrfFetch(`${sourceLifecyclePrefix}/disconnect`, { method: 'POST' });
      await fetchStatus();
      setNodes([]);
      setContacts([]);
      setMessages([]);
      setMeshCoreNodes([]);
      // Clear push-event bookkeeping so a fresh connect doesn't resurrect
      // stale contacts/local-node from refs.
      contactsRef.current.clear();
      localNodeRef.current = null;
      seqCursorRef.current = 0;
    } catch (_err) {
      console.error('Disconnect error:', _err);
    } finally {
      setLoading(false);
    }
  }, [sourceLifecyclePrefix, csrfFetch, fetchStatus, setMeshCoreNodes]);

  const refreshContacts = useCallback(async () => {
    setLoading(true);
    try {
      const response = await csrfFetch(`${mcPrefix}/contacts/refresh`, { method: 'POST' });
      const data = await parseJsonResponse(response);
      if (data.success) {
        // The server now returns the same shape as GET /contacts, including
        // the synthetic local row (#4449) — stampLocal is belt-and-braces
        // on top of that, not a substitute for it.
        const fresh = ((data.data ?? []) as MeshCoreContact[]).map(stampLocal);
        setContacts(fresh);
        setMeshCoreNodes(mapContactsToNodes(fresh));
        // Keep the push-event ref view in sync with the manual refresh so
        // a subsequent contact:updated event doesn't reintroduce stale rows.
        contactsRef.current = new Map(fresh.map(c => [c.publicKey, c]));
        recomputeNodes();
      } else {
        setError(data.error || 'Failed to refresh contacts');
      }
    } catch (_err) {
      setError('Failed to refresh contacts');
    } finally {
      setLoading(false);
    }
  }, [mcPrefix, csrfFetch, setMeshCoreNodes, recomputeNodes, stampLocal]);

  const resetContactPath = useCallback(async (publicKey: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/reset-path`,
        { method: 'POST' },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        if (reportTxDisabled(response.status, data)) return false;
        setError(data.error || 'Failed to reset path');
        return false;
      }
      // Optimistic local update so the UI flips to "unknown" instantly. The
      // server has already mirrored the cleared row to meshcore_nodes; we
      // skip a full refreshContacts() call to avoid hammering the device.
      setContacts(prev => prev.map(c => (
        c.publicKey === publicKey ? { ...c, outPath: null, pathLen: null } : c
      )));
      contactsRef.current.set(publicKey, {
        ...(contactsRef.current.get(publicKey) ?? { publicKey }),
        outPath: null,
        pathLen: null,
      });
      return true;
    } catch (_err) {
      setError('Failed to reset path');
      return false;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const discoverContactPath = useCallback(async (publicKey: string): Promise<DiscoverPathStart | null> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/discover-path`,
        { method: 'POST' },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        if (reportTxDisabled(response.status, data)) return null;
        setError(data.error || 'Failed to discover path');
        return null;
      }
      // #5508: ok() envelope — the wait budget rides under `data`.
      const body = (data.data ?? {}) as Partial<DiscoverPathStart>;
      const num = (v: unknown, fallback: number) =>
        typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
      return {
        suggestedTimeoutMs: num(body.suggestedTimeoutMs, 0),
        discoveryTimeoutMs: num(body.discoveryTimeoutMs, DISCOVER_PATH_DEFAULT_TIMEOUT_MS),
      };
    } catch (_err) {
      setError('Failed to discover path');
      return null;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const discoverNodes = useCallback(async (
    mode: 'nearby' | 'repeaters' | 'sensors',
  ): Promise<{ returned: number; newCount: number; nodes: DiscoveredNode[] } | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/discover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        if (reportTxDisabled(response.status, data)) return null;
        setError(data.error || 'Failed to discover nodes');
        return null;
      }
      // Auto-added responders are already mirrored server-side; refresh so
      // they appear in the contact/node lists immediately.
      if (data.returned > 0) {
        await refreshContacts();
      }
      return {
        returned: data.returned ?? 0,
        newCount: data.new ?? 0,
        // Older servers (or the region-discovery path) omit `nodes` entirely;
        // an absent list must read as "no detail", not crash the view.
        nodes: Array.isArray(data.nodes) ? (data.nodes as DiscoveredNode[]) : [],
      };
    } catch (_err) {
      setError('Failed to discover nodes');
      return null;
    }
  }, [mcPrefix, csrfFetch, refreshContacts, reportTxDisabled]);

  const getDiscoverable = useCallback(async (): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/discoverable`);
      const data = await parseJsonResponse(response);
      return data.success ? !!data.enabled : false;
    } catch (_err) {
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const setDiscoverable = useCallback(async (enabled: boolean): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/discoverable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to update discoverable setting');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Failed to update discoverable setting');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const getDefaultScope = useCallback(async (): Promise<string> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/default-scope`);
      const data = await parseJsonResponse(response);
      return data.success ? (typeof data.scope === 'string' ? data.scope : '') : '';
    } catch (_err) {
      return '';
    }
  }, [mcPrefix, csrfFetch]);

  const setDefaultScope = useCallback(async (scope: string): Promise<string | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/default-scope`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to update default scope');
        return null;
      }
      return typeof data.scope === 'string' ? data.scope : '';
    } catch (_err) {
      setError('Failed to update default scope');
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const getSenderNamePolicy = useCallback(async (): Promise<SenderNamePolicy | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/sender-names`);
      const data = await parseJsonResponse(response);
      const d = data.data as Partial<SenderNamePolicy> | undefined;
      return data.success && d && typeof d.enabled === 'boolean' && Array.isArray(d.allowedNames)
        ? { enabled: d.enabled, allowedNames: d.allowedNames }
        : null;
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const fetchUsableSenderNames = useCallback(async (): Promise<UsableSenderNames | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/sender-names`);
      const data = await parseJsonResponse(response);
      return parseUsableSenderNames(data);
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const setSenderNamePolicy = useCallback(async (policy: SenderNamePolicy): Promise<SenderNamePolicy | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/sender-names`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(policy),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to update sender names');
        return null;
      }
      return data.data as SenderNamePolicy;
    } catch (_err) {
      setError('Failed to update sender names');
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const getDefaultPathHashSize = useCallback(async (): Promise<1 | 2 | 3> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/default-path-hash-size`);
      const data = await parseJsonResponse(response);
      const n = Number(data?.size);
      return data?.success && (n === 2 || n === 3) ? n : 1;
    } catch (_err) {
      return 1;
    }
  }, [mcPrefix, csrfFetch]);

  const setDefaultPathHashSize = useCallback(async (size: 1 | 2 | 3): Promise<1 | 2 | 3 | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/default-path-hash-size`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ size }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to update default path hash size');
        return null;
      }
      const n = Number(data.size);
      return n === 2 || n === 3 ? n : 1;
    } catch (_err) {
      setError('Failed to update default path hash size');
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const discoverRegions = useCallback(async () => {
    try {
      const response = await csrfFetch(`${mcPrefix}/regions/discover`, { method: 'POST' });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        if (reportTxDisabled(response.status, data)) return null;
        setError(data.error || 'Failed to discover regions');
        return null;
      }
      return {
        regions: Array.isArray(data.regions) ? data.regions : [],
        perRepeater: Array.isArray(data.perRepeater) ? data.perRepeater : [],
        noZeroHopRepeaters: data.noZeroHopRepeaters === true,
      };
    } catch (_err) {
      setError('Failed to discover regions');
      return null;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  /**
   * Saved-regions catalog for the scope-override datalist.
   *
   * Deliberately does NOT surface a global error, matching `getDefaultScope`
   * above: this only feeds optional autocomplete suggestions, and its route is
   * `requireAuth()` + `configuration: read`. Reporting the failure meant an
   * anonymous read-only viewer opening a MeshCore channel got the raw 401 body
   * — "Authentication required" — as a banner across a page that was otherwise
   * working, which reads as "you can't view this channel".
   */
  const fetchSavedRegions = useCallback(async (): Promise<SavedRegion[] | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/saved-regions`);
      const data = await parseJsonResponse(response);
      if (!data.success) return null;
      return Array.isArray(data.regions) ? (data.regions as SavedRegion[]) : [];
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const addSavedRegion = useCallback(async (name: string, note?: string | null): Promise<SavedRegion | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/saved-regions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, note: note ?? null }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to save region');
        return null;
      }
      return (data.region as SavedRegion) ?? null;
    } catch (_err) {
      setError('Failed to save region');
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const deleteSavedRegion = useCallback(async (id: number): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/saved-regions/${encodeURIComponent(String(id))}`, {
        method: 'DELETE',
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to delete region');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Failed to delete region');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const loginRemote = useCallback(async (
    publicKey: string,
    password: string,
    rememberPassword?: boolean,
    opts?: MeshCoreLoginCallOptions,
  ) => {
    try {
      const response = await csrfFetch(`${mcPrefix}/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicKey, password, rememberPassword, requestId: opts?.requestId }),
      });
      const data = await parseJsonResponse(response);
      reportTxDisabled(response.status, data);
      return {
        success: !!data.success,
        persisted: data.persisted,
        syncReenabled: data.syncReenabled === true,
        error: data.error,
        code: data.code,
        reason: data.reason,
        cancelled: data.code === 'LOGIN_CANCELLED',
        attempts: data.attempts,
        role: parseMeshcoreLoginRole(data.role),
      };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Network error' };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const sendCliCommand = useCallback(async (
    publicKey: string,
    command: string,
    opts?: { timeoutMs?: number; confirm?: boolean },
  ) => {
    try {
      const response = await csrfFetch(`${mcPrefix}/admin/cli`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicKey,
          command,
          ...(opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
          ...(opts?.confirm ? { confirm: true } : {}),
        }),
      });
      const data = await parseJsonResponse(response);
      if (data.success && data.data) {
        return { ok: true as const, reply: data.data.reply, elapsedMs: data.data.elapsedMs };
      }
      reportTxDisabled(response.status, data);
      return { ok: false as const, error: data.error || 'Unknown error', code: data.code, status: response.status };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : 'Network error' };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const getRemoteAdminCapability = useCallback(async () => {
    try {
      const response = await csrfFetch(`${mcPrefix}/admin/credentials-capability`);
      const data = await parseJsonResponse(response);
      if (data.success && data.data) return data.data;
      return null;
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const sendLocalCliCommand = useCallback(async (
    command: string,
    opts?: { timeoutMs?: number; confirm?: boolean },
  ) => {
    try {
      const response = await csrfFetch(`${mcPrefix}/cli`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command,
          ...(opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
          ...(opts?.confirm ? { confirm: true } : {}),
        }),
      });
      const data = await parseJsonResponse(response);
      if (data.success && data.data) {
        return { ok: true as const, reply: data.data.reply, elapsedMs: data.data.elapsedMs };
      }
      reportTxDisabled(response.status, data);
      return { ok: false as const, error: data.error || 'Unknown error', code: data.code, status: response.status };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : 'Network error' };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const loginRemoteWithSaved = useCallback(async (publicKey: string, opts?: MeshCoreLoginCallOptions) => {
    try {
      const response = await csrfFetch(`${mcPrefix}/admin/login-with-saved`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicKey, requestId: opts?.requestId }),
      });
      const data = await parseJsonResponse(response);
      reportTxDisabled(response.status, data);
      return {
        success: !!data.success,
        usedStored: data.usedStored,
        syncReenabled: data.syncReenabled === true,
        error: data.error,
        code: data.code,
        reason: data.reason,
        cancelled: data.code === 'LOGIN_CANCELLED',
        attempts: data.attempts,
        role: parseMeshcoreLoginRole(data.role),
      };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Network error' };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const getLoginProgress = useCallback(async (requestId: string): Promise<MeshCoreLoginProgressSnapshot | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/admin/login-progress/${encodeURIComponent(requestId)}`);
      if (!response.ok) return null;
      const data = await parseJsonResponse(response);
      return data.success && data.data ? (data.data as MeshCoreLoginProgressSnapshot) : null;
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const cancelLogin = useCallback(async (requestId: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/admin/login-cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId }),
      });
      const data = await parseJsonResponse(response);
      return !!data.success;
    } catch (_err) {
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const startNeighboursFetch = useCallback<MeshCoreNeighboursFetchActions['startNeighboursFetch']>(
    (publicKey, requestId) => createNeighboursFetchActions(csrfFetch, mcPrefix).startNeighboursFetch(publicKey, requestId),
    [mcPrefix, csrfFetch],
  );
  const getNeighboursFetchProgress = useCallback<MeshCoreNeighboursFetchActions['getNeighboursFetchProgress']>(
    (publicKey, requestId) => createNeighboursFetchActions(csrfFetch, mcPrefix).getNeighboursFetchProgress(publicKey, requestId),
    [mcPrefix, csrfFetch],
  );
  const cancelNeighboursFetch = useCallback<MeshCoreNeighboursFetchActions['cancelNeighboursFetch']>(
    (publicKey, requestId) => createNeighboursFetchActions(csrfFetch, mcPrefix).cancelNeighboursFetch(publicKey, requestId),
    [mcPrefix, csrfFetch],
  );

  const forgetRemoteCredential = useCallback(async (publicKey: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/admin/credentials/${encodeURIComponent(publicKey)}`,
        { method: 'DELETE' },
      );
      const data = await parseJsonResponse(response);
      return !!data.success;
    } catch (_err) {
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const getRemoteAdminSession = useCallback(async (publicKey: string): Promise<MeshCoreRemoteAdminSession | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/admin/session/${encodeURIComponent(publicKey)}`);
      const data = await parseJsonResponse(response);
      return data.success && data.data ? (data.data as MeshCoreRemoteAdminSession) : null;
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const logoutRemote = useCallback(async (publicKey: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/admin/session/${encodeURIComponent(publicKey)}`,
        { method: 'DELETE' },
      );
      const data = await parseJsonResponse(response);
      return !!data.success;
    } catch (_err) {
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const getRemoteStatus = useCallback(async (publicKey: string): Promise<MeshCoreRemoteStatus | null> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/admin/status/${encodeURIComponent(publicKey)}`,
      );
      const data = await parseJsonResponse(response);
      if (data.success && data.data) return data.data as MeshCoreRemoteStatus;
      reportTxDisabled(response.status, data);
      return null;
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const shareContact = useCallback(async (publicKey: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/share`,
        { method: 'POST' },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        const error = data.error || 'Failed to share contact';
        if (reportTxDisabled(response.status, data)) return { ok: false, error };
        setError(error);
        return { ok: false, error };
      }
      return { ok: true };
    } catch (_err) {
      const error = 'Failed to share contact';
      setError(error);
      return { ok: false, error };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const suggestContactPath = useCallback(async (publicKey: string): Promise<PathSuggestion | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/suggested-path`);
      const data = await parseJsonResponse(response);
      return data?.success ? (data.data as PathSuggestion) : null;
    } catch {
      return null;
    }
  }, [csrfFetch, mcPrefix]);

  const setContactOutPath = useCallback(async (publicKey: string, outPath: string, hashBytes: 1 | 2 | 3 = 1): Promise<boolean> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/out-path`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ outPath, hashBytes }),
        },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to set path');
        return false;
      }
      // #4625: the device applying the write but not acknowledging it is a
      // SUCCESS with a caveat, not a failure — a busy device often misses the
      // ack window. Surfacing it through setError() would put it back in
      // the error channel, which is the bug we just fixed, so it goes out as
      // an informational toast instead.
      if (data.ackConfirmed === false) {
        showToast(
          t(
            'meshcore.out_path.applied_unconfirmed',
            'Path applied, but the device did not confirm it in time. This is common on a busy device.',
          ),
          'warning',
        );
      }
      // Optimistic local update so the UI shows the new hops without a
      // round trip. The server has already mirrored the new bytes to
      // meshcore_nodes; refreshContacts() will happen on the next
      // PathUpdated push if the firmware reroutes.
      const trimmed = outPath.trim();
      const newPathLen = trimmed === '' ? 0 : trimmed.split(',').length;
      setContacts(prev => prev.map(c => (
        c.publicKey === publicKey
          ? { ...c, outPath: trimmed, pathLen: newPathLen }
          : c
      )));
      const existing = contactsRef.current.get(publicKey) ?? { publicKey };
      contactsRef.current.set(publicKey, { ...existing, outPath: trimmed, pathLen: newPathLen });
      return true;
    } catch (_err) {
      setError('Failed to set path');
      return false;
    }
  }, [mcPrefix, csrfFetch, showToast, t]);

  const traceContactPath = useCallback(async (
    publicKey: string,
    opts: { autoReturn?: boolean } = {},
  ): Promise<TracePathResult | TracePathTimeout | null> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/trace-path`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ autoReturn: opts.autoReturn === true }),
        },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        if (reportTxDisabled(response.status, data)) return null;
        // #5588: "no reply" is a normal trace outcome, shown next to the
        // button with the time waited. It is not retried.
        if (data.code === 'MESHCORE_TRACE_TIMEOUT') {
          const waitMs = typeof data.waitMs === 'number' && Number.isFinite(data.waitMs) && data.waitMs > 0
            ? data.waitMs
            : null;
          return { timedOut: true, waitMs };
        }
        setError(data.error || 'Trace path failed');
        return null;
      }
      return { hops: data.hops, lastSnr: data.lastSnr, path: Array.isArray(data.path) ? data.path : undefined };
    } catch (_err) {
      setError('Trace path failed');
      return null;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const pingContactZeroHop = useCallback(async (publicKey: string): Promise<ZeroHopPingResult> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/ping`,
        { method: 'POST' },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        reportTxDisabled(response.status, data);
        return { ok: false, error: data.error || 'Ping failed' };
      }
      return {
        ok: true,
        hopHash: data.data.hopHash,
        rttMs: data.data.rttMs,
        snrToTarget: data.data.snrToTarget ?? null,
        snrFromTarget: data.data.snrFromTarget,
      };
    } catch (_err) {
      return { ok: false, error: 'Ping failed' };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const addContactToDevice = useCallback(async (
    publicKey: string,
    confirmFull = false,
  ): Promise<AddContactToDeviceResponse> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/add-to-device`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmFull }),
        },
      );
      const body = await parseJsonResponse(response);
      if (!body.success) {
        return {
          success: false,
          code: body.code,
          error: body.error,
          count: body.count,
          maxContacts: body.maxContacts,
        };
      }
      const data = (body.data ?? {}) as { status?: string; count?: number; maxContacts?: number | null; evicted?: string[] };
      // The server pushes contact updates too; mark it locally so the panel
      // re-enables login/export without waiting for the push — including when
      // the node was DB-only and not yet in `contactsRef`.
      const lower = publicKey.toLowerCase();
      let existingKey: string | null = null;
      let existing: MeshCoreContact | undefined;
      for (const [k, v] of contactsRef.current.entries()) {
        if (k.toLowerCase() === lower) {
          existingKey = k;
          existing = v;
          break;
        }
      }
      if (existing && existingKey) {
        const updated = { ...existing, onDevice: true };
        contactsRef.current.set(existingKey, updated);
        setContacts(Array.from(contactsRef.current.values()));
      } else {
        const nodeRow = nodesRef.current.find((n) => n.publicKey.toLowerCase() === lower);
        if (nodeRow) {
          const promoted = contactFromMeshCoreNode(nodeRow, { onDevice: true });
          contactsRef.current.set(promoted.publicKey, promoted);
          setContacts(Array.from(contactsRef.current.values()));
        }
      }
      return { success: true, ...data };
    } catch (_err) {
      return { success: false, error: 'Network error' };
    }
  }, [mcPrefix, csrfFetch]);

  const removeContact = useCallback(async (publicKey: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}`,
        { method: 'DELETE' },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to remove contact');
        return false;
      }
      setContacts(prev => prev.filter(c => c.publicKey !== publicKey));
      contactsRef.current.delete(publicKey);
      recomputeNodes();
      // recomputeNodes() keeps DB-only rows (#5349); the server deleted this
      // node's row too, so drop it explicitly.
      setNodes(prev => prev.filter(n => n.publicKey !== publicKey));
      return true;
    } catch (_err) {
      setError('Failed to remove contact');
      return false;
    }
  }, [mcPrefix, csrfFetch, recomputeNodes]);

  const setNodeFavorite = useCallback(async (publicKey: string, isFavorite: boolean): Promise<boolean> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/nodes/${encodeURIComponent(publicKey)}/favorite`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ isFavorite }),
        },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to update favorite');
        return false;
      }
      // Optimistically reflect the new flag so the list re-pins immediately,
      // without waiting for the next snapshot poll. The server is the source
      // of truth — getAllNodes() will confirm on the next refresh.
      setNodes(prev => prev.map(n =>
        n.publicKey === publicKey ? { ...n, isFavorite } : n));
      return true;
    } catch (_err) {
      setError('Failed to update favorite');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const setContactRemoteCli = useCallback(async (publicKey: string, allowed: boolean): Promise<string | null> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/nodes/${encodeURIComponent(publicKey)}/remote-cli`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ allowed }),
        },
      );
      const data = await parseJsonResponse(response);
      if (!data.success) return data.error || 'Failed to update remote CLI permission';
      const existing = contactsRef.current.get(publicKey);
      if (existing && typeof data.data?.flags === 'number') {
        contactsRef.current.set(publicKey, { ...existing, flags: data.data.flags });
        setContacts(Array.from(contactsRef.current.values()));
      }
      return null;
    } catch (_err) {
      return 'Network error';
    }
  }, [mcPrefix, csrfFetch]);

  const setNodePositionOverride = useCallback(async (publicKey: string, input: MeshCorePositionOverrideInput): Promise<void> => {
    const url = `${mcPrefix}/nodes/${encodeURIComponent(publicKey)}/position-override`;
    const response = input.enabled
      ? await csrfFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        })
      : await csrfFetch(url, { method: 'DELETE' });
    const data = await parseJsonResponse(response);
    if (!data.success) {
      throw new Error(data.error || 'Failed to save position override');
    }
    await loadSnapshot();
  }, [mcPrefix, csrfFetch, loadSnapshot]);

  const exportContact = useCallback(async (
    publicKey: string,
    opts?: { quiet?: boolean; onError?: (message: string) => void },
  ): Promise<number[] | null> => {
    try {
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/export`,
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        const serverMessage =
          typeof data.error === 'string' && data.error.trim().length > 0
            ? data.error.trim()
            : null;
        if (serverMessage) opts?.onError?.(serverMessage);
        if (!opts?.quiet) setError(serverMessage || 'Failed to export contact');
        return null;
      }
      return data.data?.advertBytes ?? null;
    } catch (_err) {
      if (!opts?.quiet) setError('Failed to export contact');
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const importContact = useCallback(async (advertBytes: number[]): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/contacts/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ advertBytes }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to import contact');
        return false;
      }
      await refreshContacts();
      return true;
    } catch (_err) {
      setError('Failed to import contact');
      return false;
    }
  }, [mcPrefix, csrfFetch, refreshContacts]);

  const importContactToken = useCallback(async (
    token: string,
    confirmFull = false,
  ): Promise<AddContactToDeviceResponse> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/contacts/import-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, confirmFull }),
      });
      const body = await parseJsonResponse(response);
      if (!body.success) {
        return {
          success: false,
          code: body.code,
          error: body.error,
          count: body.count,
          maxContacts: body.maxContacts,
        };
      }
      const data = (body.data ?? {}) as { status?: string; count?: number; maxContacts?: number | null; evicted?: string[] };
      await refreshContacts();
      return { success: true, ...data };
    } catch (_err) {
      return { success: false, error: 'Network error' };
    }
  }, [mcPrefix, csrfFetch, refreshContacts]);

  const syncDeviceTime = useCallback(async (): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/sync-time`, { method: 'POST' });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to sync device time');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Failed to sync device time');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const getNeighbours = useCallback(async (
    publicKey: string,
    opts?: { count?: number; offset?: number; orderBy?: number },
  ) => {
    try {
      const params = new URLSearchParams();
      if (opts?.count) params.set('count', String(opts.count));
      if (opts?.offset) params.set('offset', String(opts.offset));
      if (opts?.orderBy !== undefined) params.set('orderBy', String(opts.orderBy));
      const qs = params.toString();
      const response = await csrfFetch(
        `${mcPrefix}/contacts/${encodeURIComponent(publicKey)}/neighbours${qs ? '?' + qs : ''}`,
      );
      const data = await parseJsonResponse(response);
      if (!data.success) {
        reportTxDisabled(response.status, data);
        return null;
      }
      return data.data as { total: number; neighbours: { publicKeyPrefix: string; heardSecondsAgo: number; snr: number }[] };
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const getRepeaterSettings = useCallback(async (): Promise<RepeaterSettingsSnapshot | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/repeater-settings`);
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to read repeater settings');
        return null;
      }
      return data.data as RepeaterSettingsSnapshot;
    } catch (_err) {
      setError('Failed to read repeater settings');
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const saveRepeaterSettings = useCallback(async (patch: RepeaterSettingsPatch): Promise<RepeaterSaveResponse | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/repeater-settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to save repeater settings');
        return null;
      }
      return data.data as RepeaterSaveResponse;
    } catch (_err) {
      setError('Failed to save repeater settings');
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const remoteSettingsCall = useCallback(async <T,>(
    path: string,
    init: RequestInit,
  ): Promise<RemoteSettingsResult<T>> => {
    try {
      const response = await csrfFetch(`${mcPrefix}${path}`, {
        ...init,
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        reportTxDisabled(response.status, data);
        return {
          ok: false,
          code: typeof data.code === 'string' ? data.code : undefined,
          error: data.error || 'Request failed',
          field: typeof data.field === 'string' ? data.field : undefined,
          retryAfterSeconds: typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined,
        };
      }
      return { ok: true, data: data.data as T };
    } catch (_err) {
      return { ok: false, error: 'Request failed' };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const readRemoteSettings = useCallback(
    (publicKey: string, groups: RemoteSettingsGroup[]) =>
      remoteSettingsCall<RemoteSettingsReadData>(`/admin/settings/${encodeURIComponent(publicKey)}/read`, {
        method: 'POST',
        body: JSON.stringify({ groups }),
      }),
    [remoteSettingsCall],
  );

  const saveRemoteSettings = useCallback(
    (publicKey: string, patch: RepeaterSettingsPatch) =>
      remoteSettingsCall<RepeaterSaveResponse>(`/admin/settings/${encodeURIComponent(publicKey)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    [remoteSettingsCall],
  );

  const powerOffDevice = useCallback(async (opts?: { confirm?: boolean }): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/power-off`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: opts?.confirm === true }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Power off failed');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Power off failed');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const rebootDevice = useCallback(async (opts?: { confirm?: boolean }): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/reboot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: opts?.confirm === true }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Reboot failed');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Reboot failed');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const getBlePin = useCallback(async (): Promise<number | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/ble-pin`);
      const data = await parseJsonResponse(response);
      if (!data.success) return null;
      return typeof data.data?.pin === 'number' ? data.data.pin : null;
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const setBlePin = useCallback(async (pin: number): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/ble-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to set BLE PIN');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Failed to set BLE PIN');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const setMultiAcks = useCallback(async (value: 0 | 1): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/multi-acks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to set multi-ACKs');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Failed to set multi-ACKs');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const factoryReset = useCallback(async (opts?: { confirm?: boolean }): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/factory-reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: opts?.confirm === true }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Factory reset failed');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Factory reset failed');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const exportPrivateKey = useCallback(async (): Promise<string | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/private-key`);
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to export private key');
        return null;
      }
      return data.data?.privateKey ?? null;
    } catch (_err) {
      setError('Failed to export private key');
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const importPrivateKey = useCallback(async (hexKey: string, opts?: { confirm?: boolean }): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/private-key`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ privateKey: hexKey, confirm: opts?.confirm === true }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        setError(data.error || 'Failed to import private key');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Failed to import private key');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const sendAdvert = useCallback(async (mode: MeshCoreAdvertMode) => {
    try {
      const response = await csrfFetch(`${mcPrefix}/advert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        if (reportTxDisabled(response.status, data)) return;
        setError(data.error || 'Failed to send advert');
      }
    } catch (_err) {
      setError('Failed to send advert');
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const sendMessage = useCallback(async (text: string, toPublicKey?: string, channelIdx?: number, scope?: string | null, senderName?: string): Promise<boolean> => {
    if (!text.trim()) return false;
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          toPublicKey: toPublicKey || undefined,
          channelIdx,
          // Only include the override when explicitly provided; omitting the key
          // lets the backend resolve the channel/default scope as usual (#3701).
          ...(scope !== undefined ? { scope } : {}),
          // Only when a name is picked (#6341 P4); omitted = the node's own name.
          ...(senderName ? { senderName } : {}),
        }),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        await fetchMessages();
        return true;
      }
      if (reportTxDisabled(response.status, data)) return false;
      setError(senderNameErrorMessage(data.code, t) ?? data.error ?? 'Failed to send message');
      return false;
    } catch (_err) {
      setError('Failed to send message');
      return false;
    }
  }, [mcPrefix, csrfFetch, fetchMessages, reportTxDisabled, t]);

  // ----- Message deletion / purge (#3981) -----
  // Each does an optimistic local prune; the server also broadcasts a
  // meshcore:messages:deleted event so other clients (and this one) converge.
  // Both prunes are idempotent filters, so the double-apply is harmless.

  const deleteMessage = useCallback(async (id: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        setMessages(prev => prev.filter(m => m.id !== id));
        return true;
      }
      setError(data.error || 'Failed to delete message');
      return false;
    } catch (_err) {
      setError('Failed to delete message');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const resendMessage = useCallback(async (id: string): Promise<{ resendCount: number; lastResendAt: number } | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/${encodeURIComponent(id)}/resend`, {
        method: 'POST',
      });
      const data = await parseJsonResponse(response);
      if (data.success && data.data) {
        const state = { resendCount: Number(data.data.resendCount), lastResendAt: Number(data.data.lastResendAt) };
        setMessages(prev => prev.map(m => (m.id === id ? { ...m, ...state } : m)));
        return state;
      }
      if (reportTxDisabled(response.status, data)) return null;
      setError(data.error || 'Failed to resend message');
      return null;
    } catch (_err) {
      setError('Failed to resend message');
      return null;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const sendReaction = useCallback(async (target: MeshCoreMessage, emoji: string): Promise<boolean> => {
    const selfKey = localNodeRef.current?.publicKey ?? '';
    const optimistic = buildOptimisticReaction(
      target,
      emoji,
      { publicKey: selfKey, name: localNodeRef.current?.name },
      Date.now(),
    );
    setMessages(prev => (prev.some(m => m.id === optimistic.id) ? prev : [...prev, optimistic]));
    const dropOptimistic = () => setMessages(prev => prev.filter(m => m.id !== optimistic.id));
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/${encodeURIComponent(target.id)}/reaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji }),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        const sent = data.data?.message as MeshCoreMessage | undefined;
        setMessages(prev => {
          const rest = prev.filter(m => m.id !== optimistic.id);
          return sent && !rest.some(m => m.id === sent.id) ? [...rest, sent] : rest;
        });
        return true;
      }
      dropOptimistic();
      if (reportTxDisabled(response.status, data)) return false;
      if (data.code === 'DUPLICATE_REACTION') return false;
      showToast(
        t(
          `meshcore.reactions.error.${data.code}`,
          t('meshcore.reactions.send_failed', 'Could not send the reaction'),
        ),
        'error',
      );
      return false;
    } catch (_err) {
      dropOptimistic();
      showToast(t('meshcore.reactions.send_failed', 'Could not send the reaction'), 'error');
      return false;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled, showToast, t]);

  const clearConversation = useCallback(async (publicKey: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/conversation/${encodeURIComponent(publicKey)}`, {
        method: 'DELETE',
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        const matches = (a?: string) => !!a && (a === publicKey || a.startsWith(publicKey) || publicKey.startsWith(a));
        setMessages(prev => prev.filter(m => !(matches(m.fromPublicKey) || matches(m.toPublicKey))));
        return true;
      }
      setError(data.error || 'Failed to clear conversation');
      return false;
    } catch (_err) {
      setError('Failed to clear conversation');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const clearChannelMessages = useCallback(async (channelIdx: number): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/channel/${channelIdx}`, {
        method: 'DELETE',
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        const key = `channel-${channelIdx}`;
        setMessages(prev => prev.filter(m => {
          if (m.fromPublicKey === key || m.toPublicKey === key) return false;
          if (channelIdx === 0 && !m.toPublicKey && !m.fromPublicKey.startsWith('channel-')) return false;
          return true;
        }));
        return true;
      }
      setError(data.error || 'Failed to clear channel messages');
      return false;
    } catch (_err) {
      setError('Failed to clear channel messages');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const purgeAllMessages = useCallback(async (): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/messages`, { method: 'DELETE' });
      const data = await parseJsonResponse(response);
      if (data.success) {
        setMessages([]);
        return true;
      }
      setError(data.error || 'Failed to purge messages');
      return false;
    } catch (_err) {
      setError('Failed to purge messages');
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  // #6186: per-peer DM history and the DM thread list, read from the server so
  // they survive channel traffic that evicts them from the shared window.
  const fetchDmMessages = useCallback(async (
    publicKey: string,
    opts?: { limit?: number; offset?: number },
  ): Promise<{ messages: MeshCoreMessage[]; hasMore: boolean }> => {
    if (!enabled) return { messages: [], hasMore: false };
    const limit = opts?.limit ?? 200;
    const offset = opts?.offset ?? 0;
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/dm/${encodeURIComponent(publicKey)}?limit=${limit}&offset=${offset}`);
      const data = await parseJsonResponse(response);
      if (data.success && Array.isArray(data.data)) {
        return { messages: data.data as MeshCoreMessage[], hasMore: Boolean(data.hasMore) };
      }
    } catch { /* fall through to empty */ }
    return { messages: [], hasMore: false };
  }, [enabled, mcPrefix, csrfFetch]);

  const fetchDmPeers = useCallback(async (): Promise<Array<{ publicKey: string; lastMessageAt: number }>> => {
    if (!enabled) return [];
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/dm-peers`);
      const data = await parseJsonResponse(response);
      if (data.success && Array.isArray(data.data)) {
        return data.data as Array<{ publicKey: string; lastMessageAt: number }>;
      }
    } catch { /* fall through to empty */ }
    return [];
  }, [enabled, mcPrefix, csrfFetch]);

  const fetchRoomMessages = useCallback(async (
    publicKey: string,
    opts?: { limit?: number; offset?: number },
  ): Promise<{ messages: MeshCoreMessage[]; hasMore: boolean }> => {
    if (!enabled) return { messages: [], hasMore: false };
    const limit = opts?.limit ?? 200;
    const offset = opts?.offset ?? 0;
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/room/${encodeURIComponent(publicKey)}?limit=${limit}&offset=${offset}`);
      const data = await parseJsonResponse(response);
      if (data.success && Array.isArray(data.data)) {
        return { messages: data.data as MeshCoreMessage[], hasMore: Boolean(data.hasMore) };
      }
    } catch { /* fall through to empty */ }
    return { messages: [], hasMore: false };
  }, [enabled, mcPrefix, csrfFetch]);

  const fetchRoomStats = useCallback(async (): Promise<Array<{ roomPublicKey: string; count: number; latest: number; latestReceivedAt: number }>> => {
    if (!enabled) return [];
    try {
      const response = await csrfFetch(`${mcPrefix}/messages/room-stats`);
      const data = await parseJsonResponse(response);
      if (data.success && Array.isArray(data.data)) {
        return data.data as Array<{ roomPublicKey: string; count: number; latest: number; latestReceivedAt: number }>;
      }
    } catch { /* fall through to empty */ }
    return [];
  }, [enabled, mcPrefix, csrfFetch]);

  const setDeviceName = useCallback(async (name: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/name`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        await fetchStatus();
        return true;
      }
      setError(data.error || 'Failed to set device name');
      return false;
    } catch (_err) {
      setError('Failed to set device name');
      return false;
    }
  }, [mcPrefix, csrfFetch, fetchStatus]);

  const setRadioParams = useCallback(async (params: { freq: number; bw: number; sf: number; cr: number }): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/radio`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        await fetchStatus();
        return true;
      }
      setError(data.error || 'Failed to update radio params');
      return false;
    } catch (_err) {
      setError('Failed to update radio params');
      return false;
    }
  }, [mcPrefix, csrfFetch, fetchStatus]);

  const setTxPower = useCallback(async (power: number): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/tx-power`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ power }),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        await fetchStatus();
        return true;
      }
      setError(data.error || 'Failed to update TX power');
      return false;
    } catch (_err) {
      setError('Failed to update TX power');
      return false;
    }
  }, [mcPrefix, csrfFetch, fetchStatus]);

  const setCoords = useCallback(async (lat: number, lon: number): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/coords`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lon }),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        await fetchStatus();
        return true;
      }
      setError(data.error || 'Failed to update coordinates');
      return false;
    } catch (_err) {
      setError('Failed to update coordinates');
      return false;
    }
  }, [mcPrefix, csrfFetch, fetchStatus]);

  const setAdvertLocPolicy = useCallback(async (policy: number): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/advert-loc-policy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ policy }),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        await fetchStatus();
        return true;
      }
      setError(data.error || 'Failed to update advert location policy');
      return false;
    } catch (_err) {
      setError('Failed to update advert location policy');
      return false;
    }
  }, [mcPrefix, csrfFetch, fetchStatus]);

  const setTelemetryMode = useCallback(async (
    endpoint: 'telemetry-mode-base' | 'telemetry-mode-loc' | 'telemetry-mode-env',
    mode: TelemetryMode,
    label: string,
  ): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/config/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = await parseJsonResponse(response);
      if (data.success) {
        await fetchStatus();
        return true;
      }
      setError(data.error || `Failed to update ${label}`);
      return false;
    } catch (_err) {
      setError(`Failed to update ${label}`);
      return false;
    }
  }, [mcPrefix, csrfFetch, fetchStatus]);

  const setTelemetryModeBase = useCallback(
    (mode: TelemetryMode) => setTelemetryMode('telemetry-mode-base', mode, 'basic telemetry mode'),
    [setTelemetryMode],
  );
  const setTelemetryModeLoc = useCallback(
    (mode: TelemetryMode) => setTelemetryMode('telemetry-mode-loc', mode, 'location telemetry mode'),
    [setTelemetryMode],
  );
  const setTelemetryModeEnv = useCallback(
    (mode: TelemetryMode) => setTelemetryMode('telemetry-mode-env', mode, 'environment telemetry mode'),
    [setTelemetryMode],
  );

  const refreshAll = useCallback(async () => {
    await loadSnapshot();
  }, [loadSnapshot]);

  const clearError = useCallback(() => setError(null), []);

  // ----- Room server -----

  const loginRoom = useCallback(async (publicKey: string, password: string, rememberPassword?: boolean, opts?: MeshCoreLoginCallOptions): Promise<{ success: boolean; persisted?: boolean; syncReenabled?: boolean; error?: string; code?: string; reason?: RoomSyncFailureReason; cancelled?: boolean }> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicKey, password, rememberPassword, requestId: opts?.requestId }),
      });
      const data = await parseJsonResponse(response);
      reportTxDisabled(response.status, data);
      return {
        success: !!data.success,
        persisted: data.persisted,
        syncReenabled: data.syncReenabled === true,
        error: data.error,
        code: data.code,
        reason: data.reason,
        cancelled: data.code === 'LOGIN_CANCELLED',
      };
    } catch (_err) {
      return { success: false, error: 'Room login request failed' };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const loginRoomWithSaved = useCallback(async (publicKey: string, opts?: MeshCoreLoginCallOptions): Promise<{ success: boolean; usedStored?: boolean; syncReenabled?: boolean; error?: string; code?: string; reason?: RoomSyncFailureReason; cancelled?: boolean }> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/login-with-saved`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicKey, requestId: opts?.requestId }),
      });
      const data = await parseJsonResponse(response);
      reportTxDisabled(response.status, data);
      return {
        success: !!data.success,
        usedStored: data.usedStored,
        syncReenabled: data.syncReenabled === true,
        error: data.error,
        code: data.code,
        reason: data.reason,
        cancelled: data.code === 'LOGIN_CANCELLED',
      };
    } catch (_err) {
      return { success: false, error: 'Room auto-login request failed' };
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const sendRoomPost = useCallback(async (roomPublicKey: string, text: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomPublicKey, text }),
      });
      const data = await parseJsonResponse(response);
      if (!data.success) {
        if (reportTxDisabled(response.status, data)) return false;
        setError(data.error || 'Failed to send room post');
        return false;
      }
      return true;
    } catch (_err) {
      setError('Failed to send room post');
      return false;
    }
  }, [mcPrefix, csrfFetch, reportTxDisabled]);

  const getLoggedInRooms = useCallback(async (): Promise<string[] | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/servers`);
      const data = await parseJsonResponse(response);
      if (!data.success || !Array.isArray(data.data)) return null;
      return (data.data as Array<{ publicKey: string; loggedIn?: boolean }>)
        .filter(r => r.loggedIn === true)
        .map(r => r.publicKey);
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const getRoomCredentials = useCallback(async (): Promise<{ canRemember: boolean; stored: Array<{ publicKey: string }> } | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/credentials`);
      const data = await parseJsonResponse(response);
      if (data.success) return { canRemember: data.canRemember, stored: data.stored ?? [] };
      return null;
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const forgetRoomCredential = useCallback(async (publicKey: string): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/credentials/${encodeURIComponent(publicKey)}`, {
        method: 'DELETE',
      });
      const data = await parseJsonResponse(response);
      return !!data.success;
    } catch (_err) {
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  const getRoomSyncConfig = useCallback(async (publicKey: string): Promise<RoomSyncConfig | null> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/sync-config?publicKey=${encodeURIComponent(publicKey)}`);
      const data = await parseJsonResponse(response);
      if (data.success) {
        return {
          enabled: data.enabled,
          intervalMinutes: data.intervalMinutes,
          failureCount: data.failureCount ?? 0,
          lastError: data.lastError ?? null,
          lastClearAt: typeof data.lastClearAt === 'number' ? data.lastClearAt : null,
          clearCooldownMs: typeof data.clearCooldownMs === 'number' ? data.clearCooldownMs : undefined,
        };
      }
      return null;
    } catch (_err) {
      return null;
    }
  }, [mcPrefix, csrfFetch]);

  const clearRoomPosts = useCallback(async (publicKey: string): Promise<ClearRoomPostsResult> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/clear-posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicKey }),
      });
      const data = await parseJsonResponse(response);
      if (data.success && data.data) {
        return {
          success: true,
          deleted: Number(data.data.deleted) || 0,
          resyncQueued: data.data.resyncQueued === true,
          clearedAt: Number(data.data.clearedAt) || 0,
          nextAllowedAt: Number(data.data.nextAllowedAt) || 0,
        };
      }
      return {
        success: false,
        error: data.error || 'Failed to clear room posts',
        code: data.code,
        retryAfterSeconds: typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined,
      };
    } catch (_err) {
      return { success: false, error: 'Failed to clear room posts' };
    }
  }, [mcPrefix, csrfFetch]);

  const setRoomSyncConfig = useCallback(async (publicKey: string, enabled: boolean, intervalMinutes?: number): Promise<boolean> => {
    try {
      const response = await csrfFetch(`${mcPrefix}/rooms/sync-config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicKey, enabled, intervalMinutes }),
      });
      const data = await parseJsonResponse(response);
      return !!data.success;
    } catch (_err) {
      return false;
    }
  }, [mcPrefix, csrfFetch]);

  return {
    status,
    nodes,
    contacts,
    messages,
    reactionResolutions,
    loading,
    hasLoadedOnce,
    error,
    actions: {
      connect,
      disconnect,
      refreshContacts,
      resetContactPath,
      discoverContactPath,
      discoverNodes,
      getDiscoverable,
      setDiscoverable,
      getDefaultScope,
      setDefaultScope,
      getSenderNamePolicy,
      fetchUsableSenderNames,
      setSenderNamePolicy,
      getDefaultPathHashSize,
      setDefaultPathHashSize,
      discoverRegions,
      fetchSavedRegions,
      addSavedRegion,
      deleteSavedRegion,
      shareContact,
      setContactOutPath,
      suggestContactPath,
      traceContactPath,
      pingContactZeroHop,
      removeContact,
      addContactToDevice,
      setNodeFavorite,
      setContactRemoteCli,
      setNodePositionOverride,
      exportContact,
      importContact,
      importContactToken,
      syncDeviceTime,
      getNeighbours,
      rebootDevice,
      getRepeaterSettings,
      saveRepeaterSettings,
      readRemoteSettings,
      saveRemoteSettings,
      powerOffDevice,
      getBlePin,
      setBlePin,
      setMultiAcks,
      factoryReset,
      exportPrivateKey,
      importPrivateKey,
      sendAdvert,
      sendMessage,
      deleteMessage,
      resendMessage,
      sendReaction,
      refreshStatus: fetchStatus,
      clearConversation,
      clearChannelMessages,
      purgeAllMessages,
      fetchDmMessages,
      fetchDmPeers,
      fetchRoomMessages,
      fetchRoomStats,
      setDeviceName,
      setRadioParams,
      setTxPower,
      setCoords,
      setAdvertLocPolicy,
      setTelemetryModeBase,
      setTelemetryModeLoc,
      setTelemetryModeEnv,
      refreshAll,
      clearError,
      loginRemote,
      sendCliCommand,
      getRemoteAdminCapability,
      forgetRemoteCredential,
      getRemoteAdminSession,
      logoutRemote,
      getRemoteStatus,
      loginRemoteWithSaved,
      getLoginProgress,
      cancelLogin,
      startNeighboursFetch,
      getNeighboursFetchProgress,
      cancelNeighboursFetch,
      sendLocalCliCommand,
      loginRoom,
      loginRoomWithSaved,
      sendRoomPost,
      getRoomCredentials,
      getLoggedInRooms,
      forgetRoomCredential,
      getRoomSyncConfig,
      setRoomSyncConfig,
      clearRoomPosts,
    },
  };
}
