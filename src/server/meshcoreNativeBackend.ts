/**
 * MeshCoreNativeBackend — native JS implementation of the MeshCore Companion
 * binary protocol, wrapping `meshcore.js`. Exposes the bridge-shaped command
 * surface that `MeshCoreManager` uses, so the manager delegates
 * `sendBridgeCommand` directly to `sendCommand` here.
 *
 * Transports: USB serial and TCP only. No BLE.
 *
 * NB: The "bridge" naming is preserved from the previous Python-bridge era as
 * the wire vocabulary `meshcoreManager.ts` already speaks; there is no
 * subprocess in this path.
 */

import { EventEmitter } from 'events';
import { createHash } from 'node:crypto';
import { logger } from '../utils/logger.js';
import { TxDisabledError } from './errors/txDisabledError.js';
import { isRfBridgeCommand, MESHCORE_RECEIVE_ONLY_MESSAGE } from './constants/meshcoreTx.js';
import {
  MESHCORE_RADIO_OP_BACKSTOP_MS,
  MeshCoreTraceTimeoutError,
  meshcoreSuggestedTimeoutMs,
  meshcoreTraceWaitMs,
} from './constants/meshcoreFirmwareTimeout.js';
import {
  MESHCORE_LOGIN_CANCELLED,
  MESHCORE_LOGIN_SENT_ACK_TIMEOUT_MS,
  meshcoreLoginReplyWaitMs,
} from './constants/meshcoreLogin.js';
import { meshcorePayloadTypeNameOrNull } from '../utils/meshcorePacketDecode.js';
import { meshCorePacketHashOrUndefined } from './services/meshcoreObserverPacket.js';
import {
  parseTraceDataPush,
  traceDataEventFromPush,
  type TraceDataBufferReader,
  type TraceDataResponse,
} from '../utils/meshcoreTrace.js';
import {
  deriveMeshCoreChannelHash,
  groupTextBodyMatchesRecv,
  tryDecodeGroupTextPayload,
} from './utils/meshcoreGroupEcho.js';
import {
  MESHCORE_CONTACT_NOT_ON_DEVICE,
  MESHCORE_DEVICE_TABLE_FULL,
  MESHCORE_ERR_CODE_NOT_FOUND,
  MESHCORE_ERR_CODE_TABLE_FULL,
} from './meshcoreDeviceContactErrors.js';
import { parseCayenneLpp } from './utils/meshcoreCayenneLpp.js';
import {
  buildSendChannelDataFrame,
  decodeMcoChannelDatagram,
  MESHCORE_MAX_GROUP_DATA_LENGTH,
} from '../utils/mcoImage/channelDatagram.js';

/**
 * Error message thrown when a remote answers a login attempt with an explicit
 * refusal (companion push code 0x86) rather than simply not answering.
 *
 * Callers use it to separate "this password is wrong" — deterministic, worth
 * acting on at once — from "the reply did not arrive", which on LoRa says
 * nothing about the password.
 */
export const MESHCORE_LOGIN_REJECTED = 'MESHCORE_LOGIN_REJECTED';

/** Fields of a LoginSuccess (0x85) push that the login command relays. */
interface LoginSuccessFields {
  isAdmin?: number;
  serverTimestamp?: number;
  aclPermissions?: number;
  firmwareVerLevel?: number;
}

// Lazy meshcore.js import. Hold the module reference so tests can swap it
// out by calling `__setMeshCoreModule(...)`. The default load path is the
// upstream package; a workspace clone can be aliased via package.json.
type AnyConnection = any;

/** How long a trace tag this backend sent is remembered as "ours" (#5722). */
const OWN_TRACE_TAG_TTL_MS = 5 * 60_000;

/** A raw meshcore.js ChannelInfo response (`getChannel()` / `getChannels()`). */
interface RawDeviceChannel {
  channelIdx: number;
  name: string;
  secret: Uint8Array;
}

/** A raw meshcore.js contact record as returned by `connection.getContacts()`.
 * These are the wire-format fields (fixed-point coords, packed out_path_len,
 * 64-byte out_path buffer) needed to re-send a contact via AddUpdateContact. */
interface RawDeviceContact {
  publicKey: Uint8Array;
  type: number;
  flags?: number;
  outPathLen: number;
  outPath: Uint8Array;
  advName: string;
  lastAdvert: number;
  advLat: number;
  advLon: number;
}

interface MeshCoreJsModule {
  NodeJSSerialConnection: new (path: string) => AnyConnection;
  TCPConnection: new (host: string, port: number) => AnyConnection;
  Constants: {
    ResponseCodes: Record<string, number>;
    PushCodes: Record<string, number>;
    CommandCodes: Record<string, number>;
    StatsTypes: { Core: number; Radio: number; Packets: number };
    SelfAdvertTypes: { ZeroHop: number; Flood: number };
    BinaryRequestTypes: { GetTelemetryData: number };
    AdvType: { None: number; Chat: number; Repeater: number; Room: number };
    TxtTypes: { Plain: number; CliData: number; SignedPlain: number };
  };
  /** OTA packet parser used to recover relay-hash chains from LogRxData. */
  Packet: {
    PAYLOAD_TYPE_TXT_MSG: number;
    PAYLOAD_TYPE_GRP_TXT: number;
    fromBytes(bytes: Uint8Array | number[]): {
      payload_type: number;
      payload_type_string?: string;
      route_type?: number;
      route_type_string?: string;
      pathLen: number;
      path: Uint8Array;
    };
    extractPathHashSize(pathLen: number): number;
    extractPathHashCount(pathLen: number): number;
  };
}

let meshcoreJsModulePromise: Promise<MeshCoreJsModule> | null = null;
let injectedModule: MeshCoreJsModule | null = null;

async function loadMeshCoreJs(): Promise<MeshCoreJsModule> {
  if (injectedModule) return injectedModule;
  if (!meshcoreJsModulePromise) {
    meshcoreJsModulePromise = (async () => {
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore — package may not yet be installed; resolved at runtime
      const mod = await import('@liamcottle/meshcore.js');
      return mod as unknown as MeshCoreJsModule;
    })();
  }
  return meshcoreJsModulePromise;
}

/** Test hook: inject a mock meshcore.js module. */
export function __setMeshCoreModule(mod: MeshCoreJsModule | null): void {
  injectedModule = mod;
  meshcoreJsModulePromise = null;
}

export interface NativeBackendConfig {
  connectionType: 'serial' | 'tcp';
  serialPort?: string;
  baudRate?: number;
  tcpHost?: string;
  tcpPort?: number;
}

/**
 * A `CMD_SEND_RAW_PACKET` failure with a stable code the manager and routes
 * can map to an HTTP status (#6282): `FIRMWARE_UNSUPPORTED` (Err 1 or a
 * companion older than v13), `TABLE_FULL` (Err 3), `ILLEGAL_ARG` (Err 6),
 * `FRAME_INVALID`, `RAW_SEND_FAILED` (any other Err), `TIMEOUT`.
 */
export class MeshCoreRawSendError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'MeshCoreRawSendError';
  }
}

/** First companion protocol version that has `CMD_SEND_RAW_PACKET` (fw 1.16). */
export const MIN_RAW_PACKET_FW_VER = 13;

export interface BridgeShapedResponse {
  id: string;
  success: boolean;
  data?: any;
  error?: string;
}

/** Bridge-shaped event the manager already knows how to handle. */
export interface BridgeShapedEvent {
  type: 'event';
  event_type: string;
  data: any;
}

// ---------------- helpers ----------------

/** One buffered LogRxData text packet awaiting its recv event (see `pendingTxtMsgPaths`). */
interface PendingRxEntry {
  hops: string[];
  /** Raw OTA path_len byte (packed: top 2 bits = hash width - 1, bottom 6 = hop count). */
  rawPathLen: number;
  /** OTA route type (0 TRANSPORT_FLOOD, 1 FLOOD, 2 DIRECT, 3 TRANSPORT_DIRECT). */
  routeType?: number;
  payloadType: number;
  /** TXT_MSG only: plaintext src_hash byte (payload[1]). */
  srcHash?: number;
  snr?: number;
  rssi?: number;
  rawHex?: string;
  /** Packet payload (after the path) as hex — the GRP_TXT decrypt input. */
  payloadHex?: string;
  /** MeshCore packet hash (16 UPPERCASE hex), or undefined if it couldn't be computed. */
  packetHash?: string;
  bufferedAt: number;
}

/**
 * Does a buffered LogRxData entry agree with a recv frame's `path_len`? The
 * firmware reports 0xFF for a direct packet and the packet's path_len byte for
 * a flood one. Accept the packed byte or its bare hop count (older frames and
 * test fixtures report the count). Unknown on either side counts as agreeing.
 */
function pathLenMatchesRecv(entry: PendingRxEntry, recvPathLen: unknown): boolean {
  if (typeof recvPathLen !== 'number' || typeof entry.routeType !== 'number') return true;
  const isDirect = entry.routeType === 0x02 || entry.routeType === 0x03;
  if (recvPathLen === 0xff) return isDirect;
  return !isDirect && (entry.rawPathLen === recvPathLen || (entry.rawPathLen & 0x3f) === recvPathLen);
}

/** What a recv event takes from its matched LogRxData entry. */
interface ConsumedRxPath {
  hops: string[];
  snr?: number;
  rssi?: number;
  rawHex?: string;
  packetHash?: string;
}

const CONTACT_MSG_RECV_CODE = 7;
/** Companion protocol v3 recv codes (firmware MyMesh.cpp, app_target_ver >= 3).
 *  `@liamcottle/meshcore.js` only parses v1 (7/8); a shared proxy (e.g.
 *  meshcore-proxy) serving a v3 client such as meshcore_py flips the radio
 *  globally to 16/17. */
const CONTACT_MSG_RECV_V3_CODE = 16;
const CHANNEL_MSG_RECV_V3_CODE = 17;
/** RESP_CODE_CHANNEL_DATA_RECV (firmware MyMesh.cpp); fallback when Constants lacks it (#6680). */
const CHANNEL_DATA_RECV_CODE = 27;

/** Shared stateless UTF-8 decoder for companion message frame text payloads. */
const utf8Decoder = new TextDecoder();

/** Per-message timeout when draining the radio's queue via CMD_SYNC_NEXT_MESSAGE. */
export const MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS = 10_000;

export interface DecodedContactMsgRecv {
  pubKeyPrefix: Uint8Array;
  pathLen: number;
  txtType: number;
  senderTimestamp: number;
  text: string;
  snr: number;
}

export interface DecodedChannelMsgRecv {
  channelIdx: number;
  pathLen: number;
  txtType: number;
  senderTimestamp: number;
  text: string;
  snr: number;
}

interface ContactMsgRecvEvent {
  pubKeyPrefix?: Uint8Array | number[];
  pathLen?: number;
  txtType?: number;
  senderTimestamp?: number;
  text?: string;
  snr?: number;
}

interface ChannelMsgRecvEvent {
  channelIdx?: number;
  pathLen?: number;
  txtType?: number;
  senderTimestamp?: number;
  text?: string;
  snr?: number;
}

/**
 * Decode a companion-protocol v3 ContactMsgRecvV3 (code 16 / 0x10) frame:
 * `[16][snr×4 i8][reserved x2][pubKeyPrefix x6][pathLen u8][txtType u8][senderTimestamp u32le][text…]`.
 */
export function parseContactMsgRecvV3Frame(frame: ArrayLike<number>): DecodedContactMsgRecv | null {
  if (!frame) return null;
  const bytes = frame instanceof Uint8Array ? frame : Uint8Array.from(frame);
  if (bytes.length < 16 || bytes[0] !== CONTACT_MSG_RECV_V3_CODE) return null;
  const snr = ((bytes[1] << 24) >> 24) / 4;
  const pubKeyPrefix = bytes.slice(4, 10);
  const pathLen = bytes[10];
  const txtType = bytes[11];
  const senderTimestamp =
    (bytes[12] | (bytes[13] << 8) | (bytes[14] << 16) | (bytes[15] << 24)) >>> 0;
  const text = utf8Decoder.decode(bytes.subarray(16));
  return { pubKeyPrefix, pathLen, txtType, senderTimestamp, text, snr };
}

/**
 * Decode a companion-protocol v3 ChannelMsgRecvV3 (code 17 / 0x11) frame:
 * `[17][snr×4 i8][reserved x2][channelIdx u8][pathLen u8][txtType u8][senderTimestamp u32le][text…]`.
 */
export function parseChannelMsgRecvV3Frame(frame: ArrayLike<number>): DecodedChannelMsgRecv | null {
  if (!frame) return null;
  const bytes = frame instanceof Uint8Array ? frame : Uint8Array.from(frame);
  if (bytes.length < 11 || bytes[0] !== CHANNEL_MSG_RECV_V3_CODE) return null;
  const snr = ((bytes[1] << 24) >> 24) / 4;
  const channelIdx = bytes[4];
  const pathLen = bytes[5];
  const txtType = bytes[6];
  const senderTimestamp =
    (bytes[7] | (bytes[8] << 8) | (bytes[9] << 16) | (bytes[10] << 24)) >>> 0;
  const text = utf8Decoder.decode(bytes.subarray(11));
  return { channelIdx, pathLen, txtType, senderTimestamp, text, snr };
}

/** TXT_TYPE_CLI_COMMAND (fw 1.18.0, #5867): a CLI line for another companion.
 *  meshcore.js's TxtTypes stops at SignedPlain (2). */
const TXT_TYPE_CLI_COMMAND = 3;

/** ContactInfo.flags bit that lets this contact run CLI lines on us (#5867). */
export const CONTACT_FLAG_REMOTE_CLI = 0x10;

/**
 * Split a raw ContactMsgRecv (v1 code 7) or ContactMsgRecvV3 (v3 code 16)
 * frame carrying a SignedPlain (room) post:
 * - v1: `[7][pubKeyPrefix x6][pathLen][txtType][senderTimestamp u32le][author x4][body…]`
 * - v3: `[16][snr][reserved x2][pubKeyPrefix x6][pathLen][txtType][senderTimestamp u32le][author x4][body…]`
 * The author prefix is raw key bytes and the body is UTF-8 text.
 */
export function splitSignedPlainPayload(frame: ArrayLike<number>): { authorPrefixHex: string; body: string } {
  // meshcore.js's serial and TCP transports hand frames over as plain number[].
  const bytes = frame instanceof Uint8Array ? frame : Uint8Array.from(frame);
  const payloadOffset = bytes.length > 0 && bytes[0] === CONTACT_MSG_RECV_V3_CODE ? 16 : 13;
  const payload = bytes.subarray(payloadOffset);
  return {
    authorPrefixHex: bytesToHex(payload.subarray(0, 4)),
    body: utf8Decoder.decode(payload.subarray(4)),
  };
}

function bytesToHex(bytes: Uint8Array | number[]): string {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Decode a contact record's packed `out_path_len` byte (#5554).
 *
 * The byte uses the same packing as the OTA `path_len`: top 2 bits =
 * hash_size-1 (00 = 1-byte, 01 = 2-byte, 10 = 3-byte hop hashes), bottom
 * 6 bits = hop count. meshcore.js reads it with `readInt8()`, so any value
 * with bit 7 set (every 3-byte path, and the 0xFF sentinel) arrives
 * NEGATIVE. Mask back to the unsigned wire byte before decoding.
 *
 * Returns:
 *  - `undefined` when the field is absent (null/undefined),
 *  - `null` for OUT_PATH_UNKNOWN (0xFF) and for the reserved `11` width
 *    (4-byte hashes, which firmware rejects), so the path reads as flood,
 *  - otherwise the hop width, hop count and byte count.
 */
export function decodeOutPathLen(
  raw: number | null | undefined,
): { hopHashBytes: 1 | 2 | 3; hopCount: number; byteCount: number } | null | undefined {
  if (raw === undefined || raw === null || !Number.isFinite(raw)) return undefined;
  const byte = raw & 0xff;
  if (byte === 0xff) return null;
  const widthBits = (byte >> 6) & 0x03;
  if (widthBits === 0x03) return null;
  const hopHashBytes = (widthBits + 1) as 1 | 2 | 3;
  const hopCount = byte & 0x3f;
  return { hopHashBytes, hopCount, byteCount: hopCount * hopHashBytes };
}

/** Firmware `OUT_PATH_UNKNOWN`: no cached route, sends flood. */
export const OUT_PATH_UNKNOWN = 0xff;
/** Firmware `MAX_PATH_SIZE`: the fixed size of a contact's `out_path`. */
export const MAX_OUT_PATH_BYTES = 64;

/**
 * Pack a hop count and hop-hash width into the `out_path_len` wire byte: the
 * inverse of {@link decodeOutPathLen}.
 *
 * Firmware `Packet::setPathHashSizeAndCount`:
 * `path_len = ((sz - 1) << 6) | (n & 63)`. A null or undefined count means no
 * route, which firmware stores as OUT_PATH_UNKNOWN (0xFF).
 *
 * Anything firmware's `Packet::isValidPathLen` would refuse — a width outside
 * 1..3, more than 63 hops, or more than 64 path bytes — also packs to 0xFF:
 * a reader then sees "no route" rather than a length that misframes the
 * path bytes behind it.
 *
 * Returns the UNSIGNED wire byte (0..255).
 */
export function encodeOutPathLen(
  hopCount: number | null | undefined,
  hopHashBytes: number = 1,
): number {
  if (hopCount === undefined || hopCount === null) return OUT_PATH_UNKNOWN;
  if (!Number.isInteger(hopCount) || hopCount < 0 || hopCount > 0x3f) return OUT_PATH_UNKNOWN;
  if (hopHashBytes !== 1 && hopHashBytes !== 2 && hopHashBytes !== 3) return OUT_PATH_UNKNOWN;
  if (hopCount * hopHashBytes > MAX_OUT_PATH_BYTES) return OUT_PATH_UNKNOWN;
  return ((hopHashBytes - 1) << 6) | hopCount;
}

/**
 * Render a MeshCore contact's `out_path` blob into a comma-separated hex
 * chain like "a3,7f,02" (1-byte hashes) or "a37f,02b0" (2-byte hashes).
 * Returns null when the firmware's OUT_PATH_UNKNOWN sentinel (0xFF — or -1
 * if meshcore.js read it as Int8) is set.
 *
 * The wire-format `out_path` field is always a 64-byte buffer; only the
 * first `outPathLen` bytes are meaningful. Each hop occupies `hopHashBytes`
 * bytes (default 1, MeshCore protocol supports 1/2/3). Some firmwares report
 * an inflated `outPathLen` (e.g. the full 64) with trailing 0x00 padding;
 * all-zero hop chunks are skipped and `pathLen` reflects only real hops.
 *
 * Note: Both MeshCore OTA packets and companion contact records use the same
 * packed `path_len` byte format: top 2 bits = hash_size−1, bottom 6 bits =
 * hop_count. Callers that read this packed byte (e.g. `get_contacts`) must
 * decode it into a byte count + hash size before calling this function; the
 * function itself treats `outPathLen` as a plain byte count.
 */
export function formatOutPath(
  outPath: Uint8Array | number[] | null | undefined,
  outPathLen: number | null | undefined,
  hopHashBytes: 1 | 2 | 3 = 1,
): { outPathHex: string | null; pathLen: number | null } {
  if (outPathLen === undefined || outPathLen === null) {
    return { outPathHex: null, pathLen: null };
  }
  // meshcore.js reads out_path_len as Int8, so 0xFF arrives as -1.
  // Treat both representations as the OUT_PATH_UNKNOWN sentinel.
  if (outPathLen < 0 || outPathLen === 0xff) {
    return { outPathHex: null, pathLen: null };
  }
  if (outPathLen === 0) {
    return { outPathHex: '', pathLen: 0 };
  }
  if (!outPath) {
    return { outPathHex: null, pathLen: null };
  }
  const arr = outPath instanceof Uint8Array ? outPath : Uint8Array.from(outPath);
  const take = Math.min(outPathLen, arr.length);
  const hops: string[] = [];
  for (let i = 0; i + hopHashBytes <= take; i += hopHashBytes) {
    let allZero = true;
    let hex = '';
    for (let j = 0; j < hopHashBytes; j++) {
      const b = arr[i + j];
      if (b !== 0) allZero = false;
      hex += b.toString(16).padStart(2, '0');
    }
    if (allZero) continue;
    hops.push(hex);
  }
  return { outPathHex: hops.join(','), pathLen: hops.length };
}

/** Manager passes telemetry mode as 'never' | 'device' | 'always'; firmware
 *  wants the underlying 2-bit value (0/1/2). Numeric pass-through is allowed
 *  so callers that already have the encoded value work unchanged. */
function telemetryModeStringToNumber(value: unknown): number {
  if (typeof value === 'number') return value & 0b11;
  if (value === 'never') return 0;
  if (value === 'device') return 1;
  if (value === 'always') return 2;
  throw new Error(`Invalid telemetry mode: ${String(value)}`);
}

/** Convert MeshCore int32 lat/lon (fixed point ×1e6) → decimal degrees, or undefined if zero. */
function fixedToDegrees(v: number | undefined): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (v === 0) return undefined;
  return v / 1e6;
}

// MeshCore wire protocol uses integer-scaled radio units, but the rest of
// MeshMonitor (UI presets, validation, API contract) speaks MHz / kHz floats.
// Centralize the conversion here so cachedSelfInfo and outbound set_radio
// frames each side of the boundary use their own native units.
//
//   radioFreq : library uses kHz uint32 (e.g. 917375 == 917.375 MHz)
//   radioBw   : library uses Hz  uint32 (e.g. 250000 == 250 kHz, 62500 == 62.5 kHz)
//   radioSf, radioCr : raw integers in both worlds.
function libFreqToMhz(v: number | undefined): number | undefined {
  return typeof v === 'number' ? v / 1000 : v;
}
function libBwToKhz(v: number | undefined): number | undefined {
  return typeof v === 'number' ? v / 1000 : v;
}
function mhzToLibFreq(v: number): number {
  return Math.round(v * 1000);
}
function khzToLibBw(v: number): number {
  return Math.round(v * 1000);
}

// ---------------- backend ----------------

/** Bridge commands that read-modify-write the shared SetOtherParams frame (#5773). */
const OTHER_PARAMS_COMMANDS: ReadonlySet<string> = new Set([
  'set_advert_loc_policy',
  'set_telemetry_mode_base',
  'set_telemetry_mode_loc',
  'set_telemetry_mode_env',
  'set_other_params',
  'set_other_params_raw', // P16 #6285: backup restore, raw byte 1 + optional multi_acks
  'set_auto_add_contacts',
  'set_multi_acks', // P8a #6257: 5th byte of SetOtherParams
]);

/** Factory reset gives up waiting for an OK/ERR after this long (the firmware closes serial first). */
const FACTORY_RESET_SILENCE_MS = 3000;

type AutoAddExchangeResult =
  | { kind: 'reply'; config: number; maxHops: number }
  | { kind: 'ok' }
  | { kind: 'err' }
  | { kind: 'timeout' };

export class MeshCoreNativeBackend extends EventEmitter {
  /** Latest raw ContactMsgRecv (v1 or v3) frame, awaiting its decoded event (#5774). */
  private lastContactMsgFrame: Uint8Array | null = null;

  /**
   * Hand back the raw frame for this decoded ContactMsgRecv event, once.
   * Returns null unless the frame is the same one: it must carry the same
   * sender prefix, txtType and sender timestamp, and be long enough to hold a
   * 4-byte author prefix. Supports both v1 (code 7) and v3 (code 16) frames.
   */
  private takeContactMsgFrame(msg: {
    pubKeyPrefix?: Uint8Array;
    txtType?: number;
    senderTimestamp?: number;
  }): Uint8Array | null {
    const frame = this.lastContactMsgFrame;
    this.lastContactMsgFrame = null;
    if (!frame || !msg?.pubKeyPrefix || msg.pubKeyPrefix.length < 6) return null;
    const isV3 = frame[0] === CONTACT_MSG_RECV_V3_CODE;
    if (frame[0] !== CONTACT_MSG_RECV_CODE && !isV3) return null;
    const base = isV3 ? 4 : 1;
    const minLen = base + 16; // 6 pubkey + 1 pathLen + 1 txtType + 4 ts + 4 author prefix
    if (frame.length < minLen) return null;
    for (let i = 0; i < 6; i++) {
      if (frame[base + i] !== msg.pubKeyPrefix[i]) return null;
    }
    if (frame[base + 7] !== msg.txtType) return null;
    const ts =
      (frame[base + 8] |
        (frame[base + 9] << 8) |
        (frame[base + 10] << 16) |
        (frame[base + 11] << 24)) >>>
      0;
    if (ts !== ((msg.senderTimestamp ?? 0) >>> 0)) return null;
    return frame;
  }

  public readonly sourceId: string;
  private config: NativeBackendConfig;
  private connection: AnyConnection | null = null;
  private constants: MeshCoreJsModule['Constants'] | null = null;
  private cachedSelfInfo: any = null;
  // Companion-protocol version of the connected node (DeviceInfo.firmwareVer),
  // cached at connect. Gates the transient truly-unscoped flood-scope command
  // (CMD_SET_FLOOD_SCOPE sub-command 0x01), which only exists on v12+ (#4932).
  // null = unknown (treated as pre-v12).
  private cachedFirmwareVer: number | null = null;
  private connected: boolean = false;
  private commandSeq: number = 0;
  private drainInFlight: boolean = false;
  /** Set when a MsgWaiting push arrives while a drain is already running. */
  private drainPending: boolean = false;
  /** Incremented on connect/disconnect so an abandoned drain from an older
   *  session cannot clobber the current session's drain state. */
  private drainSession: number = 0;
  /** Cancels the currently pending syncNextMessage wait (clears timer + listeners)
   *  on disconnect/reconnect so no dangling timer or listeners outlive the link. */
  private abortSyncNextMessage: (() => void) | null = null;
  /** Fails the active syncNextMessage wait immediately when a malformed v3
   *  message reply arrives instead of stalling for the full 10s timeout. */
  private rejectSyncNextMessage: ((err: Error) => void) | null = null;

  /** Diagnostic threshold: warn once if a single drain pass pulls more messages
   *  than expected (e.g. a proxy failing to pop its queue). */
  private static readonly DRAIN_WARN_THRESHOLD = 256;

  /** Invalidate any active drain session and tear down pending timer/listeners. */
  private resetDrainState(): void {
    this.drainSession++;
    this.abortSyncNextMessage?.();
    this.abortSyncNextMessage = null;
    this.rejectSyncNextMessage = null;
    this.drainInFlight = false;
    this.drainPending = false;
    this.lastContactMsgFrame = null;
  }
  /** Tags of traces this backend sent, so a TraceData push can be told apart
   *  from one the radio merely overheard (#5722). tag → expiry ms. */
  private readonly ownTraceTags = new Map<number, number>();

  /**
   * Push tags of our live telemetry subscriptions (#6695), synced by the
   * subscription service. A subscribed node's push reaches us as an untagged
   * PUSH_CODE_BINARY_RESPONSE (0x8C) whose tag field is this push tag. Pushes
   * with a known tag become `telemetry_push` events, and the tag-less 0x8C
   * waits (request_regions / request_owner) skip them.
   */
  private readonly telemetryPushTags = new Set<number>();
  /**
   * Recent LogRxData-derived TXT_MSG/GRP_TXT packet metadata, oldest-first. The
   * firmware emits LogRxData immediately before dispatching the txt-msg-specific
   * recv event (ContactMsgRecv / ChannelMsgRecv) for the same packet, so we
   * buffer the parsed path here and consume it on the next message recv to give
   * the bridge event the real relay-hash chain (and the raw OTA bytes for scope
   * resolution) rather than just the packed pathLen byte. The RX SNR is carried
   * alongside the path (it only appears on LogRxData, not on the txt-msg recv
   * event) so the message event — and {SNR}/{ROUTE} in auto-ack/auto-responder
   * templates, plus the MeshCore scope/region badge — has it.
   *
   * This is a small FIFO, NOT a single slot. On a busy mesh several text packets
   * can be in flight; with a single slot a second packet's LogRxData clobbered
   * the first's buffer before its recv consumed it, so the first message lost
   * its route/SNR and — most visibly — its scope badge (received-message scope
   * intermittently blank on busy meshes, even though the raw bytes were
   * captured). {@link consumePendingPath} matches by MESSAGE KIND, then for
   * channels by decrypting the frame (#5357) and for DMs by the 8-bit sender
   * src_hash — NOT hop count (issue #4883) — so concurrent packets no longer
   * evict each other.
   *
   * Each entry records `payloadType` (TXT_MSG vs GRP_TXT) so a channel recv only
   * ever consumes a GRP_TXT and a DM recv only ever consumes a TXT_MSG, and (for
   * TXT_MSG) `srcHash` — the plaintext src-hash byte from the OTA header, which
   * is a real per-sender discriminator that the recv event carries as
   * `pubKeyPrefix[0]`. This replaces the fragile hop-count correlator that made
   * every 0-hop packet look identical (issue #4883).
   */
  private pendingTxtMsgPaths: PendingRxEntry[] = [];

  /**
   * Packet hashes (#5357) of text packets a recv already consumed, with the time
   * of consumption. The firmware logs a packet (LogRxData) BEFORE its dedup
   * check, so every flood copy of a message we already decoded is still logged.
   * Without this, a late copy would sit in the buffer and a DM recv from the
   * same sender could take it for the NEXT message. Copies whose hash is here
   * are not buffered; entries expire after {@link CONSUMED_HASH_TTL_MS}.
   */
  private recentlyConsumedHashes = new Map<string, number>();
  /** Flood copies of one packet keep arriving for a few seconds; 30s is ample. */
  private static readonly CONSUMED_HASH_TTL_MS = 30_000;

  /**
   * Channel-secret lookup supplied by the manager (#5357). The backend has no DB
   * access; the manager keeps an in-memory cache of the source's channel secrets
   * and hands this sync lookup in, so a channel recv can decrypt the buffered
   * GRP_TXT frames and take only the one that proves to be this message. `null`
   * (unset, or a channel we don't hold) means channel messages get no
   * path/SNR/raw/hash attached — never a FIFO guess.
   */
  private channelSecretResolver: ((channelIdx: number) => Uint8Array | null) | null = null;

  /**
   * Maximum age (ms) of a buffered LogRxData path before it is garbage-collected.
   *
   * IMPORTANT (issue #4883): this window is NO LONGER the correlation mechanism.
   * Correlation is by message kind + DM src_hash (see {@link consumePendingPath});
   * age is only a GC backstop that drops "poison" entries — overheard packets whose
   * matching recv never arrives (a GRP_TXT for a channel we don't hold, or a
   * LogRxData with no following recv) — so they can't sit at the head of the FIFO
   * and be handed to a later message. It was previously 500ms AND a hard freshness
   * guard; making it the correlator meant a slow companion (e.g. T-Echo) that took
   * ~600ms between LogRxData and its recv lost route/SNR/scope entirely. 2000ms is
   * generous enough for slow serial companions while still reaping genuine poison.
   */
  private static readonly PENDING_PATH_MAX_AGE_MS = 2000;
  /**
   * Cap on buffered LogRxData entries. With the wider (2s) GC window and no
   * poison-filter on GRP_TXT (channel messages for channels we don't hold are
   * still buffered), more entries can accumulate briefly on a busy mesh before GC
   * reaps them, so this is bumped from 8. It remains only a backstop against
   * unbounded growth from a burst of recv-less LogRxData; the oldest entry is
   * dropped when it is exceeded.
   */
  private static readonly PENDING_PATH_MAX_ENTRIES = 32;
  /** Constructor reference for the meshcore.js Packet parser, populated when the module loads. */
  private PacketCtor: MeshCoreJsModule['Packet'] | null = null;
  /**
   * Correlation tag of the most recent node-discovery request (CMD 55,
   * CTL_TYPE_NODE_DISCOVER_REQ). NODE_DISCOVER_RESP pushes (0x8E) echo the
   * tag; we only surface responses whose tag matches, so stale replies from
   * a prior discovery don't leak into the current one. Each new discovery
   * overwrites this; late matching replies still auto-add (desirable).
   */
  private pendingDiscoverTag: number | null = null;
  /**
   * When true, reply to incoming NODE_DISCOVER_REQ control packets with a
   * zero-hop NODE_DISCOVER_RESP carrying our public key — i.e. make this
   * companion discoverable by others (MeshCore firmware doesn't do this for
   * companions; see issue #1027). Opt-in: it transmits our presence. Set by
   * the manager from the per-source `meshcoreRespondToDiscovery` setting.
   */
  private respondToDiscovery: boolean = false;
  /**
   * Receive-only mirror pushed by the manager (#4547). Same push mechanism
   * as `respondToDiscovery` — this class holds no `databaseService` handle,
   * so it learns the state from `MeshCoreManager.setReceiveOnly()` /
   * `startNativeBackend()`, never by reading settings itself.
   */
  private receiveOnly: boolean = false;
  /**
   * Timestamps (ms) of recent discovery responses we've sent, for rate
   * limiting. Mirrors the firmware repeater's "max 4 per 120s" guard so an
   * abusive/looping requester can't make us beacon continuously.
   */
  private discoverRespTimes: number[] = [];

  constructor(sourceId: string, config: NativeBackendConfig) {
    super();
    this.sourceId = sourceId;
    this.config = config;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async connect(): Promise<void> {
    const mod = await loadMeshCoreJs();
    this.constants = mod.Constants;
    this.PacketCtor = mod.Packet ?? null;

    if (this.config.connectionType === 'tcp') {
      if (!this.config.tcpHost || !this.config.tcpPort) {
        throw new Error('TCP host and port required for native TCP transport');
      }
      this.connection = new mod.TCPConnection(this.config.tcpHost, this.config.tcpPort);
    } else {
      if (!this.config.serialPort) {
        throw new Error('Serial port required for native serial transport');
      }
      this.connection = new mod.NodeJSSerialConnection(this.config.serialPort);
    }

    this.resetDrainState();

    // Wire all push handlers BEFORE connect — meshcore.js may emit immediately.
    this.wirePushEvents();

    // Listen for connection-side disconnect BEFORE connecting so a link drop
    // during or right after the transport opens (e.g. before the SelfInfo
    // handshake completes) is still observed — not only drops after a fully
    // established connection.
    const conn = this.connection;
    conn.on('disconnected', () => {
      if (this.connection !== conn) return;
      this.connected = false;
      this.resetDrainState();
      this.emit('disconnected');
    });

    try {
      await this.connection.connect();

      // meshcore.js onConnected() does NOT send AppStart automatically —
      // we must explicitly request SelfInfo after the transport is open.
      const selfInfo = await this.connection.getSelfInfo(10_000);
      this.cachedSelfInfo = {
        ...selfInfo,
        // Normalize wire kHz/Hz to MeshMonitor MHz/kHz so every downstream
        // consumer (selfInfoToBridgeShape → manager → UI) sees consistent units.
        radioFreq: libFreqToMhz(selfInfo?.radioFreq),
        radioBw: libBwToKhz(selfInfo?.radioBw),
      };

      // Cache the companion-protocol version so the flood-scope path can gate
      // the v12+ truly-unscoped command (#4932). Best-effort — a node/firmware
      // that doesn't answer DeviceQuery just stays "unknown" (pre-v12).
      try {
        const info = await this.connection.deviceQuery(1);
        this.cachedFirmwareVer = typeof info?.firmwareVer === 'number' ? info.firmwareVer : null;
      } catch (verErr) {
        this.cachedFirmwareVer = null;
        // meshcore.js can reject with NO argument on an uncorrelated Err ack
        // (#5102) — don't assume verErr is an Error.
        const detail = verErr instanceof Error ? verErr.message : String(verErr);
        logger.debug(`[MeshCoreNative:${this.sourceId}] deviceQuery for version failed: ${detail}`);
      }
    } catch (err) {
      // Detach `this.connection` BEFORE resetting drain state and awaiting
      // close() so a deferred events.js `MsgWaiting` firing while close()
      // yields cannot pass `this.connection !== rxConn` and re-arm a drain.
      const failedConn = this.connection;
      this.connection = null;
      this.resetDrainState();
      // A failed connect (e.g. a SelfInfo handshake timeout right after a USB
      // replug) MUST release the serial fd. Otherwise the OS-level handle
      // lingers with the port held open and blocks every subsequent open on
      // the same path with "Cannot lock port" until the process restarts
      // (#4922). The library close() is best-effort — a port that never
      // finished opening may throw "Port is not open"; swallow that.
      try {
        await failedConn?.close?.();
      } catch (closeErr) {
        // meshcore.js can reject with NO argument on an uncorrelated Err ack
        // (#5102) — don't assume closeErr is an Error.
        const detail = closeErr instanceof Error ? closeErr.message : String(closeErr);
        logger.debug(
          `[MeshCoreNative:${this.sourceId}] close after failed connect threw: ${detail}`,
        );
      }
      throw err;
    }

    this.connected = true;
    logger.info(`[MeshCoreNative:${this.sourceId}] Connected`);
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    const conn = this.connection;
    this.connection = null;
    this.resetDrainState();
    if (conn) {
      try {
        await conn.close?.();
      } catch (err) {
        // meshcore.js can reject with NO argument on an uncorrelated Err ack
        // (#5102) — don't assume err is an Error.
        const detail = err instanceof Error ? err.message : String(err);
        logger.debug(`[MeshCoreNative:${this.sourceId}] close threw: ${detail}`);
      }
    }
    this.cachedSelfInfo = null;
    this.cachedFirmwareVer = null;
  }

  // ---------------- push event wiring ----------------

  /**
   * Pretty-print the relay-hash chain extracted from an OTA `path` field.
   * `pathLen` is the packed wire byte (top 2 bits = hash size index, bottom
   * 6 bits = hop count). Returns an array of lowercase hex strings per
   * hop, or [] if no path is present.
   */
  private decodePathHops(path: Uint8Array, pathLen: number): string[] {
    if (!this.PacketCtor) return [];
    if (pathLen === 0xff) return []; // direct route — no relay hashes
    const hashSize = this.PacketCtor.extractPathHashSize(pathLen);
    const hopCount = this.PacketCtor.extractPathHashCount(pathLen);
    if (hopCount <= 0 || hashSize <= 0) return [];
    const hops: string[] = [];
    for (let i = 0; i < hopCount; i++) {
      const offset = i * hashSize;
      const slice = path.subarray(offset, offset + hashSize);
      if (slice.length === 0) break;
      const hex = Array.from(slice).map(b => b.toString(16).padStart(2, '0')).join('');
      hops.push(hex);
    }
    return hops;
  }

  /**
   * Consume the LogRxData path/SNR/raw buffered by a preceding push event,
   * correlating it to the current message-recv event so {SNR}/{ROUTE}, the
   * scope/region badge and the packet hash (#5357) come from the *matching*
   * packet (issues #3589, #4883).
   *
   * Firmware ordering: the companion logs a packet (LogRxData) the moment it is
   * received, BEFORE its dedup check, then queues the decoded message; the recv
   * (ContactMsgRecv / ChannelMsgRecv) only arrives when we pull it. So the buffer
   * can hold several flood copies of one packet, other packets in flight, and
   * overheard traffic whose recv never comes.
   *
   * Matching:
   *   - channel (#5357): decrypt-and-verify. Using the manager-supplied secret for
   *     the recv's channel, take the OLDEST GRP_TXT entry whose channel hash
   *     matches, whose MAC verifies, and whose plaintext timestamp and
   *     `"Name: text"` body equal the recv's `sender_timestamp` and text. That is
   *     proof the frame IS this message. If no entry verifies (no secret, a
   *     backlog message synced after reconnect, a channel we don't hold) nothing
   *     is attached — no FIFO guess.
   *   - DM: BEST-EFFORT. TXT_MSG bodies are encrypted with the sender's shared
   *     secret, which the companion never exports, so no content proof is
   *     possible. Candidates are TXT_MSG entries whose plaintext src_hash equals
   *     the sender's `pubKeyPrefix[0]` (falling back to entries whose src_hash we
   *     couldn't read, but never one with a known, different src_hash). When
   *     several share the src_hash, the recv's `path_len` (flood hop byte, or
   *     0xFF = direct) and — if the recv frame carries one (v3) — its SNR break
   *     the tie; otherwise the oldest wins.
   *
   * Hop count alone is never the correlator (that was the #4883 bug).
   *
   * The chosen entry is spliced out (consume-once) together with every other
   * buffered copy of the same packet (same packet hash), and the hash is
   * remembered so later copies aren't buffered at all. Stale entries are GC'd
   * first (age only, see `PENDING_PATH_MAX_AGE_MS`).
   */
  private consumePendingPath(recv: {
    kind: 'dm' | 'channel';
    pubKeyPrefix?: Uint8Array;
    /** Recv frame path_len: flood hop byte, 0xFF = direct. DM tie-breaker only. */
    pathLen?: unknown;
    /** Recv frame SNR (v3 frames only). DM tie-breaker only. */
    snr?: unknown;
    channelIdx?: unknown;
    senderTimestamp?: unknown;
    text?: unknown;
  }): ConsumedRxPath | undefined {
    const now = Date.now();
    // GC poison first — an overheard buffer whose matching recv never arrived
    // must not sit in the FIFO and attach to a later message.
    this.pendingTxtMsgPaths = this.pendingTxtMsgPaths.filter(
      (e) => now - e.bufferedAt <= MeshCoreNativeBackend.PENDING_PATH_MAX_AGE_MS,
    );
    this.pruneConsumedHashes(now);
    if (this.pendingTxtMsgPaths.length === 0) return undefined;

    const idx = recv.kind === 'channel' ? this.findVerifiedChannelEntry(recv) : this.findDmEntry(recv);
    if (idx === -1) return undefined;

    const [buffered] = this.pendingTxtMsgPaths.splice(idx, 1); // consume-once
    if (buffered.packetHash) {
      // Drop the other flood copies of this packet and refuse later ones.
      const hash = buffered.packetHash;
      this.pendingTxtMsgPaths = this.pendingTxtMsgPaths.filter((e) => e.packetHash !== hash);
      this.recentlyConsumedHashes.set(hash, now);
    }
    return {
      hops: buffered.hops,
      snr: buffered.snr,
      rssi: buffered.rssi,
      rawHex: buffered.rawHex,
      packetHash: buffered.packetHash,
    };
  }

  /** Expire {@link recentlyConsumedHashes} entries older than the TTL. */
  private pruneConsumedHashes(now: number): void {
    for (const [hash, at] of this.recentlyConsumedHashes) {
      if (now - at > MeshCoreNativeBackend.CONSUMED_HASH_TTL_MS) this.recentlyConsumedHashes.delete(hash);
    }
  }

  /**
   * Channel half of {@link consumePendingPath}: the index of the oldest buffered
   * GRP_TXT entry that decrypts, with this channel's secret, to exactly the
   * recv's timestamp and text. -1 when none does.
   */
  private findVerifiedChannelEntry(recv: { channelIdx?: unknown; senderTimestamp?: unknown; text?: unknown }): number {
    if (!this.channelSecretResolver || typeof recv.channelIdx !== 'number') return -1;
    if (typeof recv.senderTimestamp !== 'number') return -1;
    let secret: Uint8Array | null = null;
    try {
      secret = this.channelSecretResolver(recv.channelIdx);
    } catch {
      secret = null;
    }
    if (!secret) return -1;

    const GRP_TXT = this.PacketCtor?.PAYLOAD_TYPE_GRP_TXT;
    const channelHash = deriveMeshCoreChannelHash(secret);
    return this.pendingTxtMsgPaths.findIndex((e) => {
      if (e.payloadType !== GRP_TXT || !e.payloadHex) return false;
      // Cheap pre-filter: payload byte 0 is the channel hash.
      if (parseInt(e.payloadHex.slice(0, 2), 16) !== channelHash) return false;
      const decoded = tryDecodeGroupTextPayload(e.payloadHex, secret);
      return (
        decoded !== null &&
        decoded.timestamp === recv.senderTimestamp &&
        groupTextBodyMatchesRecv(decoded.body, recv.text)
      );
    });
  }

  /**
   * DM half of {@link consumePendingPath} (best-effort; see there). Returns the
   * index of the chosen TXT_MSG entry, or -1.
   */
  private findDmEntry(recv: { pubKeyPrefix?: Uint8Array; pathLen?: unknown; snr?: unknown }): number {
    const TXT_MSG = this.PacketCtor?.PAYLOAD_TYPE_TXT_MSG;
    const entries = this.pendingTxtMsgPaths;
    const indicesWhere = (pred: (e: PendingRxEntry) => boolean): number[] =>
      entries.flatMap((e, i) => (e.payloadType === TXT_MSG && pred(e) ? [i] : []));

    // Prefer a strict src_hash match (the real 8-bit discriminator).
    const wantSrc = recv.pubKeyPrefix && recv.pubKeyPrefix.length > 0 ? recv.pubKeyPrefix[0] : null;
    let candidates = wantSrc !== null ? indicesWhere((e) => e.srcHash === wantSrc) : [];
    // Fail-open: TXT_MSG entries whose srcHash we couldn't read (e.g. the
    // backend/mock didn't expose the OTA header byte). Never an entry whose
    // known srcHash differs — that would be a wrong-sender attach.
    if (candidates.length === 0) candidates = indicesWhere((e) => typeof e.srcHash !== 'number');
    if (candidates.length <= 1) return candidates[0] ?? -1;

    // Tie-break among same-sender candidates (oldest-first order preserved).
    const pathOk = (e: PendingRxEntry): boolean => pathLenMatchesRecv(e, recv.pathLen);
    const snrOk = (e: PendingRxEntry): boolean =>
      typeof recv.snr !== 'number' || (typeof e.snr === 'number' && Math.abs(e.snr - recv.snr) <= 0.25);
    return (
      candidates.find((i) => pathOk(entries[i]) && snrOk(entries[i])) ??
      candidates.find((i) => pathOk(entries[i])) ??
      candidates.find((i) => snrOk(entries[i])) ??
      candidates[0]
    );
  }

  /**
   * Set (or clear) the manager's channel-secret lookup used to verify channel
   * messages against buffered GRP_TXT frames (#5357). Must be synchronous — it
   * runs inside the recv handler.
   */
  setChannelSecretResolver(resolver: ((channelIdx: number) => Uint8Array | null) | null): void {
    this.channelSecretResolver = resolver;
  }

  private wirePushEvents(): void {
    if (!this.connection || !this.constants) return;
    const { PushCodes, ResponseCodes } = this.constants;

    // LogRxData: emitted for every received OTA packet (when a serial
    // client is attached). The companion-level txt-msg recv events
    // (ContactMsgRecv / ChannelMsgRecv) strip the relay-hash chain, so
    // we parse the raw bytes here, buffer the path for TXT_MSG / GRP_TXT
    // packets, and let the matching message-recv handler consume it (see
    // consumePendingPath for how a recv picks its frame).
    //
    // We also surface EVERY parsed packet as an `ota_packet` bridge event
    // so the MeshCore Packet Monitor can show full OTA metadata (route
    // type, payload type, relay path, SNR/RSSI, raw bytes). The monitor is
    // opt-in and gated downstream in the manager, so emitting here is cheap.
    // TraceData (#5722): the firmware pushes this for EVERY completed TRACE the
    // radio hears, not only replies to traces we sent. Keep the corrected
    // parser and a listener for the whole session and surface each one as a
    // `trace_data` bridge event; the manager stores the per-hop SNRs. This is
    // receive-only: nothing is sent. The per-request listener in the
    // `trace_path` dispatch case keeps working beside it.
    if (typeof PushCodes?.TraceData === 'number') {
      const c = this.connection;
      c.onTraceDataPush = (bufferReader: TraceDataBufferReader) => {
        c.emit(PushCodes.TraceData, parseTraceDataPush(bufferReader));
      };
      c.on(PushCodes.TraceData, (trace: TraceDataResponse) => {
        try {
          const now = Date.now();
          for (const [t, until] of this.ownTraceTags) if (until <= now) this.ownTraceTags.delete(t);
          this.emitBridgeEvent('trace_data', traceDataEventFromPush(trace, this.ownTraceTags.has(trace.tag >>> 0)));
        } catch (err) {
          logger.debug(`[MeshCoreNative:${this.sourceId}] trace_data push ignored: ${(err as Error).message}`);
        }
      });
    }

    // Telemetry subscription pushes (#6695): receive-only, nothing is sent.
    // meshcore.js's own sendBinaryRequest matches replies by tag, so a push
    // never resolves one of those.
    if (typeof PushCodes?.BinaryResponse === 'number') {
      this.connection.on(PushCodes.BinaryResponse, (r: { tag?: number; responseData?: Uint8Array }) => {
        const tag = typeof r?.tag === 'number' ? r.tag >>> 0 : -1;
        if (!this.telemetryPushTags.has(tag)) return;
        try {
          const data: Uint8Array = r.responseData ?? new Uint8Array();
          const timestamp = data.length >= 4 ? Buffer.from(data).readUInt32LE(0) : 0;
          this.emitBridgeEvent('telemetry_push', {
            tag,
            timestamp,
            records: parseCayenneLpp(data.subarray(4)),
          });
        } catch (err) {
          logger.debug(`[MeshCoreNative:${this.sourceId}] telemetry push ignored: ${(err as Error).message}`);
        }
      });
    }

    if (typeof PushCodes?.LogRxData === 'number' && this.PacketCtor) {
      const PacketCtor = this.PacketCtor;
      const TXT_MSG = PacketCtor.PAYLOAD_TYPE_TXT_MSG;
      // Channel/group messages ride GRP_TXT (0x05), not TXT_MSG (0x02). They
      // surface as ChannelMsgRecv, which also carries a path that {ROUTE}/{SNR}
      // need — so buffer the path for both payload types (issue #3710).
      const GRP_TXT = PacketCtor.PAYLOAD_TYPE_GRP_TXT;
      this.connection.on(PushCodes.LogRxData, (rx: any) => {
        try {
          const raw: Uint8Array | undefined = rx?.raw;
          if (!raw || raw.length === 0) return;
          const pkt = PacketCtor.fromBytes(raw);
          const hops = this.decodePathHops(pkt.path, pkt.pathLen);

          // `lastSnr`/`lastRssi` come from the LogRxData metadata (connection.js).
          // The SNR only appears here, NOT on the subsequent txt-msg recv event,
          // so it must be buffered with the path for the message event to carry
          // it (auto-ack/auto-responder {SNR}).
          const snr = typeof rx?.lastSnr === 'number' ? rx.lastSnr : undefined;
          const rssi = typeof rx?.lastRssi === 'number' ? rx.lastRssi : undefined;

          // Buffer the relay-hash chain + SNR for the next message recv event:
          // TXT_MSG → ContactMsgRecv (DM), GRP_TXT → ChannelMsgRecv (channel).
          // Buffering DMs only was why {ROUTE}/{SNR} worked on DMs but resolved
          // to "—" on hashtag/private channel messages (issue #3710). `bufferedAt`
          // lets the recv handler reject a stale buffer whose matching recv never
          // arrived (issue #3589 mis-correlation guard).
          if (pkt.payload_type === TXT_MSG || pkt.payload_type === GRP_TXT) {
            const payload = (pkt as { payload?: Uint8Array }).payload;
            const isDm = pkt.payload_type === TXT_MSG;
            // Poison filter (#4883): only buffer packets that will actually
            // produce a recv. LogRxData fires for EVERY overheard OTA packet,
            // but ContactMsgRecv only fires for DMs addressed to us. An
            // overheard DM for another node (dest_hash != our pubkey byte 0)
            // never gets a recv, so buffering it just leaves a stale entry at
            // the head of the FIFO that mis-attributes its route/SNR/scope to
            // our NEXT DM — the root cause here. Drop those at buffer time.
            // Fail-open when we don't yet know our own pubkey.
            const selfFirstByte = this.cachedSelfInfo?.publicKey?.[0];
            const overheardDm =
              isDm &&
              payload != null &&
              payload.length > 0 &&
              typeof selfFirstByte === 'number' &&
              payload[0] !== selfFirstByte;
            // NOTE: GRP_TXT (channel) is not poison-filtered here. A packet for a
            // channel we don't hold is buffered, never verifies against a recv
            // (#5357 decrypt-and-verify), and is reaped by the age GC.
            const rawHex = bytesToHex(raw);
            const packetHash = meshCorePacketHashOrUndefined(rawHex);
            // A later flood copy of a packet a recv already consumed (#5357):
            // the firmware logs it before dedup, but no recv will follow.
            const alreadyConsumed =
              packetHash !== undefined && this.recentlyConsumedHashes.has(packetHash);
            if (!overheardDm && !alreadyConsumed) {
              // For DMs, byte 1 is the plaintext src_hash — the real 8-bit
              // discriminator matched against the recv's pubKeyPrefix[0]. For
              // GRP_TXT byte 1 is a MAC byte (not a src hash), so leave it unset.
              const srcHash = isDm && payload != null && payload.length > 1 ? payload[1] : undefined;
              // Buffer raw_hex too so the message handler can resolve the scope/
              // region the packet was sent under (#3742 Phase 2). Push onto the
              // FIFO (consumed by the matching recv, oldest-first) rather than
              // overwriting a single slot, so concurrent text packets on a busy
              // mesh don't evict each other's route/SNR/scope.
              this.pendingTxtMsgPaths.push({
                hops,
                rawPathLen: pkt.pathLen,
                routeType: typeof pkt.route_type === 'number' ? pkt.route_type : undefined,
                payloadType: pkt.payload_type,
                srcHash,
                snr,
                rssi,
                rawHex,
                payloadHex: payload != null ? bytesToHex(payload) : undefined,
                packetHash,
                bufferedAt: Date.now(),
              });
              // Backstop against unbounded growth (recv-less LogRxData bursts).
              if (this.pendingTxtMsgPaths.length > MeshCoreNativeBackend.PENDING_PATH_MAX_ENTRIES) {
                this.pendingTxtMsgPaths.shift();
              }
            }
          }
          this.emitBridgeEvent('ota_packet', {
            payload_type: pkt.payload_type,
            // meshcore.js names only the types it shipped with, so newer ones
            // (MULTIPART, CONTROL) arrive null and would log unnamed.
            payload_type_string:
              pkt.payload_type_string ?? meshcorePayloadTypeNameOrNull(pkt.payload_type) ?? undefined,
            route_type: pkt.route_type,
            route_type_string: pkt.route_type_string,
            path_len_raw: pkt.pathLen,
            hop_count: hops.length,
            path_hops: hops,
            snr,
            rssi,
            payload_size: raw.length,
            raw_hex: bytesToHex(raw),
          });
        } catch {
          // Best-effort: a malformed log line shouldn't break the message stream.
        }
      });
    }

    // ContactMsgRecv (v1 code 7 / v3 code 16) → contact_message (plain DM),
    // cli_reply (txtType=CliData), or room_message (txtType=SignedPlain, pushed
    // by a room server).
    // MeshCore overlays its remote-admin CLI on the same TXT_MSG packet type;
    // the only distinguisher is the 1-byte txtType field. Routing the three to
    // separate bridge events keeps CLI output out of the chat log, room posts
    // out of the DM stream, and lets sendCliCommand correlate replies by
    // source pubkey prefix.
    const rxConn = this.connection;
    // Only treat v3 as natively supported when meshcore.js defines BOTH the
    // ResponseCode AND a v3-capable handler — constants.js can declare
    // reserved codes before connection.js parses them (cf. LoginFail).
    // Upstream meshcore.js v1.14.0 (d7d6721) handles v3 via a 2-arg
    // `onContactMsgRecvResponse(bufferReader, isV3)` /
    // `onChannelMsgRecvResponse(bufferReader, isV3)` signature (emitting
    // ContactMsgRecv / ChannelMsgRecv with `snr`).
    const hasNativeContactV3 =
      typeof ResponseCodes.ContactMsgRecvV3 === 'number' &&
      (typeof rxConn.onContactMsgRecvV3Response === 'function' ||
        (typeof rxConn.onContactMsgRecvResponse === 'function' &&
          rxConn.onContactMsgRecvResponse.length >= 2));
    const hasNativeChannelV3 =
      typeof ResponseCodes.ChannelMsgRecvV3 === 'number' &&
      (typeof rxConn.onChannelMsgRecvV3Response === 'function' ||
        (typeof rxConn.onChannelMsgRecvResponse === 'function' &&
          rxConn.onChannelMsgRecvResponse.length >= 2));

    const txtTypes = this.constants.TxtTypes;
    const handleContactMsg = (msg: ContactMsgRecvEvent) => {
      if (this.connection !== rxConn) return;
      const pubKeyPrefix =
        msg.pubKeyPrefix instanceof Uint8Array
          ? msg.pubKeyPrefix
          : msg.pubKeyPrefix
            ? Uint8Array.from(msg.pubKeyPrefix)
            : undefined;
      // Consumed exactly once per decoded event, so one frame's bytes can never
      // attach to another message. Only room posts use it.
      const rawFrame = this.takeContactMsgFrame({
        pubKeyPrefix,
        txtType: msg.txtType,
        senderTimestamp: msg.senderTimestamp,
      });
      const isCliReply =
        txtTypes && typeof msg.txtType === 'number' && msg.txtType === txtTypes.CliData;
      const isRoomPost =
        txtTypes && typeof msg.txtType === 'number' && msg.txtType === txtTypes.SignedPlain;

      if (msg.txtType === TXT_TYPE_CLI_COMMAND) {
        // fw 1.18.0 (#5867): a peer sent us a CLI line and its contact entry
        // lacks the remote-CLI bit, so the firmware handed it to the app
        // instead of running it. It is not a chat message: storing it as a DM
        // would let auto-ack / auto-responders answer it over the air.
        this.consumePendingPath({ kind: 'dm', pubKeyPrefix, pathLen: msg.pathLen, snr: msg.snr });
        logger.info(
          `[MeshCoreNative:${this.sourceId}] dropped a CLI command from ${bytesToHex(pubKeyPrefix ?? new Uint8Array())} (remote CLI not allowed for that contact)`,
        );
        return;
      }

      if (isRoomPost) {
        // SignedPlain: room server post. The first 4 bytes of the text body
        // are the original author's public-key prefix (raw binary); the
        // remainder is the post text.
        //
        // A room post is still a TXT_MSG on the wire, so the preceding
        // LogRxData buffered a path for it. Consume (and discard) it here so
        // the room post's own buffer can't leak onto the NEXT contact/channel
        // message — that leak attached a stale SNR/route to an unrelated
        // message (part of issue #3589). We don't surface SNR on room posts.
        this.consumePendingPath({ kind: 'dm', pubKeyPrefix, pathLen: msg.pathLen, snr: msg.snr });
        // meshcore.js decodes the whole payload as UTF-8 before we see it, so
        // every author-prefix byte >= 0x80 is already U+FFFD in `msg.text`
        // (#5774). The raw frame, tapped from the 'rx' event that fires just
        // before the decoded event, is the only source of the true bytes.
        let authorPrefixHex = '';
        let postBody: string;
        if (rawFrame) {
          const post = splitSignedPlainPayload(rawFrame);
          authorPrefixHex = post.authorPrefixHex;
          postBody = post.body;
        } else {
          // No matching raw frame: the prefix is unrecoverable. Leave the
          // author unknown rather than store a corrupted string as a key.
          logger.debug(
            `[MeshCoreNative:${this.sourceId}] room post without a matching raw frame; author unknown`,
          );
          postBody = String(msg.text ?? '').substring(4);
        }

        this.emitBridgeEvent('room_message', {
          room_pubkey_prefix: bytesToHex(pubKeyPrefix ?? new Uint8Array()),
          author_pubkey_prefix: authorPrefixHex,
          text: postBody,
          sender_timestamp: msg.senderTimestamp,
          snr: undefined,
        });
        return;
      }

      // Consume the path buffered by the preceding LogRxData event, correlated
      // to THIS DM by src_hash (#4883). Returns undefined when the buffer is
      // absent, stale, or for a different sender (issue #3589).
      const consumedPath = this.consumePendingPath({
        kind: 'dm',
        pubKeyPrefix,
        pathLen: msg.pathLen,
        snr: msg.snr,
      });
      const fallbackSnr = typeof msg.snr === 'number' && Number.isFinite(msg.snr) ? msg.snr : undefined;
      const payload = {
        pubkey_prefix: bytesToHex(pubKeyPrefix ?? new Uint8Array()),
        text: msg.text,
        sender_timestamp: msg.senderTimestamp,
        txt_type: typeof msg.txtType === 'number' ? msg.txtType : undefined,
        // ContactMsgRecv pathLen is the packed wire byte (top 2 bits =
        // hash size - 1, bottom 6 bits = hop count). 0xFF marks "sent
        // direct"; otherwise the hop count is `pathLen & 0x3F`.
        path_len: typeof msg.pathLen === 'number' ? msg.pathLen : undefined,
        // Per-packet relay-hash chain recovered from the preceding
        // LogRxData event (raw OTA bytes). undefined when LogRxData is
        // not available (e.g. backend started without raw logging).
        path_hops: consumedPath?.hops,
        snr: consumedPath?.snr ?? fallbackSnr,
        // RSSI rides the same buffered LogRxData as SNR (#4504). It was already
        // parsed from the OTA metadata; it just never reached the message.
        rssi: consumedPath?.rssi,
        // Raw OTA bytes (from the same preceding LogRxData) so the manager can
        // resolve the scope/region the message was sent under (#3742 Phase 2).
        raw_hex: consumedPath?.rawHex,
        // MeshCore packet hash of the matched frame (#5357). BEST-EFFORT for
        // DMs: src_hash + path_len correlation, no content proof.
        packet_hash: consumedPath?.packetHash,
      };
      this.emitBridgeEvent(isCliReply ? 'cli_reply' : 'contact_message', payload);
    };
    rxConn.on(ResponseCodes.ContactMsgRecv, handleContactMsg);
    if (hasNativeContactV3 && ResponseCodes.ContactMsgRecvV3 !== ResponseCodes.ContactMsgRecv) {
      rxConn.on(ResponseCodes.ContactMsgRecvV3, handleContactMsg);
    }

    // ChannelMsgRecv (v1 code 8 / v3 code 17) → channel_message
    const handleChannelMsg = (msg: ChannelMsgRecvEvent) => {
      if (this.connection !== rxConn) return;
      // Decrypt-and-verify (#5357): only a buffered GRP_TXT that decrypts to
      // this exact timestamp + text is attached; otherwise nothing is.
      const consumedPath = this.consumePendingPath({
        kind: 'channel',
        channelIdx: msg.channelIdx,
        senderTimestamp: msg.senderTimestamp,
        text: msg.text,
      });
      const fallbackSnr = typeof msg.snr === 'number' && Number.isFinite(msg.snr) ? msg.snr : undefined;
      this.emitBridgeEvent('channel_message', {
        channel_idx: msg.channelIdx,
        text: msg.text,
        sender_timestamp: msg.senderTimestamp,
        // Same packed-byte semantics as contact_message above.
        path_len: typeof msg.pathLen === 'number' ? msg.pathLen : undefined,
        path_hops: consumedPath?.hops,
        snr: consumedPath?.snr ?? fallbackSnr,
        // Same buffered LogRxData that carries SNR (#4504).
        rssi: consumedPath?.rssi,
        // Raw OTA bytes for scope/region resolution (#3742 Phase 2).
        raw_hex: consumedPath?.rawHex,
        // MeshCore packet hash of the verified frame (#5357).
        packet_hash: consumedPath?.packetHash,
      });
    };
    rxConn.on(ResponseCodes.ChannelMsgRecv, handleChannelMsg);
    if (hasNativeChannelV3 && ResponseCodes.ChannelMsgRecvV3 !== ResponseCodes.ChannelMsgRecv) {
      rxConn.on(ResponseCodes.ChannelMsgRecvV3, handleChannelMsg);
    }

    // ChannelDataRecv (0x1B) → channel_message, for MCOimg pictures only (#6680).
    // MeshCore One sends a channel drawing as group data, not text. The frame
    // carries its own SNR and path_len but no timestamp and no "Name: " text;
    // the name rides inside the MCO Advanced envelope. Other datagrams have no
    // consumer yet and are dropped here.
    this.connection.on(ResponseCodes.ChannelDataRecv ?? CHANNEL_DATA_RECV_CODE, (msg: any) => {
      const decoded = decodeMcoChannelDatagram(msg?.dataType, msg?.data);
      if (!decoded) {
        logger.debug(
          `[MeshCoreNative:${this.sourceId}] Ignored channel datagram (data_type=0x${Number(msg?.dataType ?? 0).toString(16).padStart(4, '0')}, ${msg?.dataLen ?? 0} bytes) on channel ${msg?.channelIdx}`,
        );
        return;
      }
      this.emitBridgeEvent('channel_message', {
        channel_idx: msg.channelIdx,
        text: decoded.text,
        // Explicit name: the manager must not parse a "Name: " prefix here.
        sender_name: decoded.senderName,
        datagram: true,
        path_len: typeof msg.pathLen === 'number' ? msg.pathLen : undefined,
        snr: typeof msg.snr === 'number' ? msg.snr : undefined,
      });
    });

    // NewAdvert (manual-add-contacts mode) carries full advert payload →
    // contact_added is the closer match (python bridge uses NEW_CONTACT for
    // this), but the manager treats contact_added and contact_advertised
    // identically.
    this.connection.on(PushCodes.NewAdvert, (advert: any) => {
      this.emitBridgeEvent('contact_added', this.advertToContactData(advert));
    });

    // Advert (auto-add-contacts mode) carries only publicKey.
    this.connection.on(PushCodes.Advert, (advert: any) => {
      this.emitBridgeEvent('contact_advertised', {
        public_key: bytesToHex(advert.publicKey),
      });
    });

    // PathUpdated → contact_path_updated
    this.connection.on(PushCodes.PathUpdated, (push: any) => {
      this.emitBridgeEvent('contact_path_updated', {
        public_key: bytesToHex(push.publicKey),
      });
    });

    // CONTACT_DELETED (0x8F) and CONTACTS_FULL (0x90) — not in meshcore.js
    // PushCodes, so read them off the raw frame stream (#5349). Firmware
    // (examples/companion_radio/MyMesh.cpp):
    //   0x8F [pub_key 32B] — the firmware evicted this contact to make room
    //                        (only when "overwrite oldest" is enabled; it never
    //                        evicts a favourite)
    //   0x90               — a new contact could not be stored: table full
    // Decode v3 message frames (16/17) when the installed meshcore.js lacks
    // native v3 handlers, suppressing meshcore.js's `console.log('unhandled
    // frame: code=16/17', frame)` fallthrough (which dumps raw plaintext bytes
    // to stdout).
    //
    // CRITICAL: meshcore.js's custom EventEmitter delivers every emit() via
    // `setTimeout(..., 0)`. Decoding and emitting ContactMsgRecv/ChannelMsgRecv
    // synchronously inside onFrameReceived immediately after `emit('rx', frame)`
    // mirrors v1 framing so `[rx(frame1), decoded(frame1)]` stay adjacent in the
    // timer queue across coalesced multi-frame bursts (preserving
    // `lastContactMsgFrame` for SignedPlain room posts and LogRxData ordering).
    const dispatchV3Frame = (frame: ArrayLike<number>): void => {
      const code = frame && frame.length > 0 ? frame[0] : -1;
      if (code === CONTACT_MSG_RECV_V3_CODE && !hasNativeContactV3) {
        const decoded = parseContactMsgRecvV3Frame(frame);
        if (decoded) {
          rxConn.emit(ResponseCodes.ContactMsgRecv, decoded);
        } else {
          const msg = `Malformed ContactMsgRecvV3 frame (len=${frame?.length ?? 0})`;
          if (this.rejectSyncNextMessage) {
            this.rejectSyncNextMessage(new Error(msg));
          } else {
            logger.warn(`[MeshCoreNative:${this.sourceId}] Dropped ${msg}`);
          }
        }
      } else if (code === CHANNEL_MSG_RECV_V3_CODE && !hasNativeChannelV3) {
        const decoded = parseChannelMsgRecvV3Frame(frame);
        if (decoded) {
          rxConn.emit(ResponseCodes.ChannelMsgRecv, decoded);
        } else {
          const msg = `Malformed ChannelMsgRecvV3 frame (len=${frame?.length ?? 0})`;
          if (this.rejectSyncNextMessage) {
            this.rejectSyncNextMessage(new Error(msg));
          } else {
            logger.warn(`[MeshCoreNative:${this.sourceId}] Dropped ${msg}`);
          }
        }
      }
    };

    const hasOnFrameReceived = typeof rxConn.onFrameReceived === 'function';
    if ((!hasNativeContactV3 || !hasNativeChannelV3) && hasOnFrameReceived) {
      const origOnFrameReceived = rxConn.onFrameReceived.bind(rxConn);
      rxConn.onFrameReceived = (frame: ArrayLike<number>) => {
        if (this.connection !== rxConn) return;
        const code = frame && frame.length > 0 ? frame[0] : -1;
        if (
          (code === CONTACT_MSG_RECV_V3_CODE && !hasNativeContactV3) ||
          (code === CHANNEL_MSG_RECV_V3_CODE && !hasNativeChannelV3)
        ) {
          rxConn.emit('rx', frame);
          dispatchV3Frame(frame);
          return;
        }
        origOnFrameReceived(frame);
      };
    }

    // Remember the latest ContactMsgRecv (v1 code 7 or v3 code 16) frame:
    // meshcore.js emits 'rx' with the frame and then, in the same turn, the
    // decoded event for that same frame. The serial and TCP transports emit a
    // plain number[] (not a Uint8Array): copy it, so later byte operations
    // never meet an array without subarray.
    rxConn.on('rx', (frame: ArrayLike<number>) => {
      if (this.connection !== rxConn) return;
      const code = frame && frame.length > 0 ? frame[0] : -1;
      this.lastContactMsgFrame =
        code === CONTACT_MSG_RECV_CODE || code === CONTACT_MSG_RECV_V3_CODE
          ? Uint8Array.from(frame)
          : null;

      // Fallback for minimal EventEmitter mocks that emit 'rx' without onFrameReceived().
      if (!hasOnFrameReceived) {
        dispatchV3Frame(frame);
      }
    });

    const PUSH_CONTACT_DELETED = 0x8F;
    const PUSH_CONTACTS_FULL = 0x90;
    this.connection.on('rx', (frame: Uint8Array) => {
      if (!frame || frame.length < 1) return;
      if (frame[0] === PUSH_CONTACT_DELETED && frame.length >= 33) {
        this.emitBridgeEvent('contact_deleted', { public_key: bytesToHex(frame.slice(1, 33)) });
      } else if (frame[0] === PUSH_CONTACTS_FULL && frame.length === 1) {
        this.emitBridgeEvent('contacts_full', {});
      }
    });

    // PathDiscoveryResponse (0x8D) — not in meshcore.js PushCodes, so we
    // intercept raw frames. Contains the bidirectional paths discovered by
    // CMD_SEND_PATH_DISCOVERY_REQ (52). Frame format:
    //   [0x8D] [reserved] [pubkey_prefix 6B] [out_path_len] [out_path...] [in_path_len] [in_path...]
    // path_len is packed: top 2 bits = hash_size-1, bottom 6 = hop_count.
    const PUSH_PATH_DISCOVERY_RESPONSE = 0x8D;
    this.connection.on('rx', (frame: Uint8Array) => {
      if (!frame || frame.length < 2 || frame[0] !== PUSH_PATH_DISCOVERY_RESPONSE) return;
      try {
        let offset = 2; // skip code + reserved
        const pubkeyPrefix = bytesToHex(frame.slice(offset, offset + 6));
        offset += 6;

        const outPathLenRaw = frame[offset++];
        const outHashSize = ((outPathLenRaw >> 6) & 0x03) + 1;
        const outHopCount = outPathLenRaw & 0x3F;
        const outPathBytes = outHopCount * outHashSize;
        const outPath = bytesToHex(frame.slice(offset, offset + outPathBytes));
        offset += outPathBytes;

        const inPathLenRaw = frame[offset++];
        const inHashSize = ((inPathLenRaw >> 6) & 0x03) + 1;
        const inHopCount = inPathLenRaw & 0x3F;
        const inPathBytes = inHopCount * inHashSize;
        const inPath = bytesToHex(frame.slice(offset, offset + inPathBytes));

        this.emitBridgeEvent('path_discovery_response', {
          pubkey_prefix: pubkeyPrefix,
          out_path_len: outHopCount,
          out_path_hex: outPath,
          out_hash_size: outHashSize,
          in_path_len: inHopCount,
          in_path_hex: inPath,
          in_hash_size: inHashSize,
        });
      } catch (err) {
        logger.warn(`[MeshCore:native] Failed to parse 0x8D frame: ${(err as Error).message}`);
      }
    });

    // ControlData (0x8E, firmware v8+) — not in meshcore.js PushCodes, so we
    // intercept raw frames. Carries the responses to CMD_SEND_CONTROL_DATA
    // (55). We only handle NODE_DISCOVER_RESP here (the active discovery
    // feature: "Discover Nearby Nodes / Repeaters"). Frame format:
    //   [0x8E] [snr×4 int8] [rssi int8] [path_len] [control_payload...]
    // control_payload for a discovery response (from src/Mesh.cpp +
    // examples/simple_repeater/MyMesh.cpp):
    //   [0] CTL_TYPE_NODE_DISCOVER_RESP(0x90) | nodeType(low 4 bits)
    //   [1] responder's inbound SNR (×4)
    //   [2..5] tag (uint32 LE, echoed from our request)
    //   [6..] public key — full 32 bytes when we requested prefix_only=false
    // We request prefix_only=false so we always get a full key (needed to
    // register a real, message-able contact). SNR shown to the user is the
    // companion's inbound SNR (frame[1]) — how well WE hear the responder.
    const PUSH_CONTROL_DATA = 0x8E;
    const CTL_TYPE_NODE_DISCOVER_REQ = 0x80;
    const CTL_TYPE_NODE_DISCOVER_RESP = 0x90;
    this.connection.on('rx', (frame: Uint8Array) => {
      if (!frame || frame.length < 5 || frame[0] !== PUSH_CONTROL_DATA) return;
      const ctlByte = frame[4];
      if (typeof ctlByte !== 'number') return;
      const ctlType = ctlByte & 0xf0;

      // Inbound discovery REQUEST — another node is asking who's nearby. The
      // firmware forwards it to us but does NOT auto-answer for companions, so
      // we reply ourselves (opt-in) to become discoverable. See #1027.
      if (ctlType === CTL_TYPE_NODE_DISCOVER_REQ) {
        this.handleDiscoverRequest(frame);
        return;
      }

      if (ctlType !== CTL_TYPE_NODE_DISCOVER_RESP) return;
      try {
        const snr = (frame[1] << 24 >> 24) / 4; // int8 → signed, ×4 scaled
        const nodeType = ctlByte & 0x0f;
        // tag is uint32 LE at control_payload offset 2 → frame offset 6
        const tag =
          (frame[6] | (frame[7] << 8) | (frame[8] << 16) | (frame[9] << 24)) >>> 0;
        if (this.pendingDiscoverTag === null || tag !== this.pendingDiscoverTag) return;

        // public key follows the tag (control_payload offset 6 → frame offset 10)
        const keyBytes = frame.slice(10);
        if (keyBytes.length < 32) {
          logger.warn(
            `[MeshCore:native] DISCOVER_RESP pubkey too short (${keyBytes.length}B); ` +
            `prefix_only response cannot be auto-added`,
          );
          return;
        }
        const publicKeyBytes = keyBytes.slice(0, 32);
        const publicKey = bytesToHex(publicKeyBytes);

        // The reverse direction was parsed-adjacent but never read: the frame
        // header SNR above is how WE heard the responder, while
        // control_payload[1] (frame[5]) is the SNR the RESPONDER measured on
        // our request — i.e. how well it hears us. Surfacing both gives the
        // same "there and back" pair the zero-hop ping already reports (#4516).
        // Read only after the length check above, so a truncated frame can't
        // produce a garbage number.
        const snrToNode = (frame[5] << 24 >> 24) / 4;
        const rssi = frame[2] << 24 >> 24;

        // Auto-add a GENUINELY NEW node to the DEVICE contact store so it's
        // actually message-able and survives the next refreshContacts() (a
        // MeshMonitor-only mirror would be clobbered by the device's list). A
        // discovery response carries no name/position/path, so a new contact is
        // added with an empty name + flood path (outPathLen 0xFF) and the device
        // learns the route later.
        //
        // CRITICAL: we must NOT re-add an EXISTING contact. addOrUpdateContact
        // overwrites ALL of a contact's fields, so re-adding a known node with an
        // empty name wipes its stored name on the device — and a later
        // refreshContacts() mirrors the nameless entry into MeshMonitor (bug:
        // "Discover Repeaters erased the node name"). An existing contact is
        // already message-able and survives a refresh, so we simply skip it.
        // Best-effort + async so rx parsing isn't blocked.
        const c = this.connection;
        if (c) {
          void (async () => {
            try {
              const existing: any[] = await c.getContacts();
              if (existing.some((ct) => bytesToHex(ct.publicKey) === publicKey)) return;
              await this.addNewDeviceContact(c, { publicKey: publicKeyBytes, type: nodeType });
            } catch (err) {
              // meshcore.js's uncorrelated global Ok/Err ack can reject this
              // promise with NO argument when a concurrent command's Err frame
              // is misattributed to it (see the `share_contact` guard above) —
              // don't assume `err` is an Error.
              const detail = err instanceof Error ? err.message : err == null ? 'no ack (uncorrelated Err)' : String(err);
              logger.warn(`[MeshCore:native] discover auto-add failed for ${publicKey.substring(0, 16)}…: ${detail}`);
            }
          })();
        }

        this.emitBridgeEvent('node_discovered', {
          public_key: publicKey,
          adv_type: nodeType,
          snr,
          snr_to_node: snrToNode,
          rssi,
        });
      } catch (err) {
        logger.warn(`[MeshCore:native] Failed to parse 0x8E discover frame: ${(err as Error).message}`);
      }
    });

    // SendConfirmed → send_confirmed (message ACK with round-trip time)
    this.connection.on(PushCodes.SendConfirmed, (push: any) => {
      this.emitBridgeEvent('send_confirmed', {
        ack_code: push.ackCode,
        round_trip_ms: push.roundTrip,
      });
    });

    // MsgWaiting → drain via syncNextMessage; meshcore.js does NOT auto-drain
    // the way python-meshcore did. Pulling the messages causes ContactMsgRecv
    // / ChannelMsgRecv to fire normally. Guard against stale deferred pushes
    // emitted by an older connection after disconnect/reconnect.
    rxConn.on(PushCodes.MsgWaiting, () => {
      if (this.connection !== rxConn) return;
      void this.drainWaitingMessages();
    });
  }

  /**
   * Enable/disable replying to inbound discovery requests (being discoverable).
   * Driven by the manager from the per-source `meshcoreRespondToDiscovery`
   * setting.
   */
  setRespondToDiscovery(enabled: boolean): void {
    this.respondToDiscovery = enabled;
  }

  /**
   * Set by `MeshCoreManager.setReceiveOnly()` and on connect in
   * `startNativeBackend()` (#4547). Gates chokepoint B: this class is the
   * only place that can put a frame on the air without going through
   * `MeshCoreManager.sendBridgeCommand`.
   */
  setReceiveOnly(enabled: boolean): void {
    this.receiveOnly = enabled;
  }

  /**
   * Reply to an inbound NODE_DISCOVER_REQ (0x8E control push) with a zero-hop
   * NODE_DISCOVER_RESP carrying our public key, so the requester discovers us.
   * Mirrors the firmware repeater's responder, but for our companion node.
   *
   * REQ frame: [0x8E][our inbound SNR×4][rssi][path_len]
   *            [ctl=0x80|prefix_only][filter][tag(4 LE)][since(4 LE, optional)]
   * RESP we send via CMD_SEND_CONTROL_DATA (55):
   *   [55][0x90|selfType][our inbound SNR×4][tag(4 LE)][pubkey (32B, or 8B if prefix_only)]
   *
   * Gated on the opt-in flag, a type-filter match, and a 4-per-120s rate limit.
   *
   * #4547: this is the single most important guard in the receive-only epic.
   * It is push-event driven (never touches `sendCommand`/`dispatch`) and
   * calls `c.sendToRadioFrame(out)` directly below — the receive-only check
   * MUST be the first statement, ahead of even the `respondToDiscovery` gate.
   */
  private handleDiscoverRequest(frame: Uint8Array): void {
    if (this.receiveOnly) {
      logger.debug(`[MeshCoreNative:${this.sourceId}] Discovery request ignored - receive-only mode`);
      return;
    }
    if (!this.respondToDiscovery) return;
    const c = this.connection;
    const selfKey: Uint8Array | undefined = this.cachedSelfInfo?.publicKey;
    if (!c || !selfKey || selfKey.length < 32) return;

    try {
      const prefixOnly = (frame[4] & 0x01) !== 0;
      const filter = frame[5];
      const selfType = (typeof this.cachedSelfInfo?.type === 'number'
        ? this.cachedSelfInfo.type
        : (this.constants?.AdvType.Chat ?? 1)) & 0x0f;
      // Only respond if the requester asked for our node type.
      if ((filter & (1 << selfType)) === 0) return;

      // Rate limit: max 4 responses per 120s (matches firmware).
      const now = Date.now();
      this.discoverRespTimes = this.discoverRespTimes.filter((t) => now - t < 120_000);
      if (this.discoverRespTimes.length >= 4) {
        logger.debug('[MeshCore:native] discovery response rate-limited');
        return;
      }
      this.discoverRespTimes.push(now);

      const inboundSnrByte = frame[1]; // echo the SNR we heard the request at
      const keyLen = prefixOnly ? 8 : 32;
      // [55, ctl, snr, tag(4), pubkey(keyLen)]
      const out = new Uint8Array(3 + 4 + keyLen);
      out[0] = 55; // CMD_SEND_CONTROL_DATA
      out[1] = (0x90 | selfType) & 0xff; // CTL_TYPE_NODE_DISCOVER_RESP | type
      out[2] = inboundSnrByte & 0xff;
      out[3] = frame[6]; out[4] = frame[7]; out[5] = frame[8]; out[6] = frame[9]; // tag
      out.set(selfKey.slice(0, keyLen), 7);
      c.sendToRadioFrame(out);
      logger.debug(
        `[MeshCore:native] Responded to discovery (type=${selfType}, prefix_only=${prefixOnly})`,
      );
    } catch (err) {
      logger.warn(`[MeshCore:native] Failed to answer discovery request: ${(err as Error).message}`);
    }
  }

  private advertToContactData(a: any): Record<string, unknown> {
    return {
      public_key: bytesToHex(a.publicKey),
      adv_name: a.advName,
      adv_type: a.type,
      last_advert: a.lastAdvert,
      latitude: fixedToDegrees(a.advLat),
      longitude: fixedToDegrees(a.advLon),
    };
  }

  private syncNextMessageOnce(conn: AnyConnection, timeoutMs: number): Promise<unknown> {
    // Preserve custom `syncNextMessage` stubs/overrides used by unit tests
    // (MockConnection without `sendCommandSyncNextMessage`, or tests that
    // assign `conn.syncNextMessage = ...`), while still bounding them with a
    // timeout and disconnect abort so a hung promise can never wedge
    // `drainInFlight` or leak a timer.
    const hasOwnSyncOverride = Object.prototype.hasOwnProperty.call(conn, 'syncNextMessage');
    if (hasOwnSyncOverride || typeof conn.sendCommandSyncNextMessage !== 'function') {
      return new Promise<unknown>((resolve, reject) => {
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        const cleanup = () => {
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          if (this.abortSyncNextMessage === onAbort) this.abortSyncNextMessage = null;
          if (this.rejectSyncNextMessage === onReject) this.rejectSyncNextMessage = null;
        };
        const finishResolve = (value: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value);
        };
        const finishReject = (err: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        };
        const onAbort = () => finishResolve(null);
        const onReject = (err: Error) => finishReject(err);
        this.abortSyncNextMessage = onAbort;
        this.rejectSyncNextMessage = onReject;
        timer = setTimeout(() => finishReject(new Error('Native command timeout: syncNextMessage')), timeoutMs);
        try {
          Promise.resolve(conn.syncNextMessage()).then(finishResolve, finishReject);
        } catch (err) {
          finishReject(err);
        }
      });
    }

    // On real meshcore.js connections, drive CMD_SYNC_NEXT_MESSAGE directly so
    // we own the timeout, disconnect abort, and listener teardown.
    //
    // IMPORTANT: use `conn.on` + `conn.off` (NOT `conn.once`). meshcore.js's
    // custom EventEmitter (`src/events.js`) wraps `once()` callbacks in an
    // anonymous `internalCallback` that `off(event, originalCb)` cannot match
    // by reference, so `once()` + `off()` leaks every un-fired listener on
    // every single message drained. `finishResolve`/`finishReject` enforce
    // 1-shot settlement and remove every listener cleanly via `conn.off`.
    const { ResponseCodes } = this.constants!;
    const channelDataCode = ResponseCodes.ChannelDataRecv ?? CHANNEL_DATA_RECV_CODE;
    const contactV3Code =
      typeof ResponseCodes.ContactMsgRecvV3 === 'number' &&
      ResponseCodes.ContactMsgRecvV3 !== ResponseCodes.ContactMsgRecv
        ? ResponseCodes.ContactMsgRecvV3
        : null;
    const channelV3Code =
      typeof ResponseCodes.ChannelMsgRecvV3 === 'number' &&
      ResponseCodes.ChannelMsgRecvV3 !== ResponseCodes.ChannelMsgRecv
        ? ResponseCodes.ChannelMsgRecvV3
        : null;

    return new Promise<unknown>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (this.abortSyncNextMessage === onAbort) {
          this.abortSyncNextMessage = null;
        }
        if (this.rejectSyncNextMessage === onReject) {
          this.rejectSyncNextMessage = null;
        }
        conn.off(ResponseCodes.ContactMsgRecv, onContactMsg);
        conn.off(ResponseCodes.ChannelMsgRecv, onChannelMsg);
        conn.off(channelDataCode, onChannelData);
        conn.off(ResponseCodes.NoMoreMessages, onNoMoreMessages);
        if (contactV3Code !== null) conn.off(contactV3Code, onContactMsg);
        if (channelV3Code !== null) conn.off(channelV3Code, onChannelMsg);
        conn.off('disconnected', onDisconnected);
      };

      const finishResolve = (value: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };

      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onContactMsg = (message: unknown) => finishResolve({ contactMessage: message });
      const onChannelMsg = (message: unknown) => finishResolve({ channelMessage: message });
      const onChannelData = (message: unknown) => finishResolve({ channelData: message });
      const onNoMoreMessages = () => finishResolve(null);
      const onDisconnected = () => finishResolve(null);
      const onAbort = () => finishResolve(null);
      const onReject = (err: Error) => finishReject(err);
      this.abortSyncNextMessage = onAbort;
      this.rejectSyncNextMessage = onReject;

      conn.on(ResponseCodes.ContactMsgRecv, onContactMsg);
      conn.on(ResponseCodes.ChannelMsgRecv, onChannelMsg);
      conn.on(channelDataCode, onChannelData);
      conn.on(ResponseCodes.NoMoreMessages, onNoMoreMessages);
      if (contactV3Code !== null) conn.on(contactV3Code, onContactMsg);
      if (channelV3Code !== null) conn.on(channelV3Code, onChannelMsg);
      conn.on('disconnected', onDisconnected);

      timer = setTimeout(() => {
        finishReject(new Error('Native command timeout: syncNextMessage'));
      }, timeoutMs);

      try {
        Promise.resolve(conn.sendCommandSyncNextMessage()).catch(finishReject);
      } catch (err) {
        finishReject(err);
      }
    });
  }

  private async drainWaitingMessages(isRetry: boolean = false): Promise<void> {
    const conn = this.connection;
    if (!conn) return;
    if (this.drainInFlight) {
      // A MsgWaiting push arrived while a drain is already running (e.g.
      // right as the radio replied NoMoreMessages, or while an earlier sync
      // was timing out). Remember it so we do one more pass when done.
      this.drainPending = true;
      return;
    }
    const session = this.drainSession;
    this.drainInFlight = true;
    let failed = false;
    let hadProgress = false;
    let drainedCount = 0;
    let warnedHighCount = false;
    try {
      while (this.connection === conn && this.drainSession === session) {
        this.drainPending = false;
        const next = await this.syncNextMessageOnce(conn, MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS);
        if (next) {
          hadProgress = true;
          drainedCount++;
          if (!warnedHighCount && drainedCount > MeshCoreNativeBackend.DRAIN_WARN_THRESHOLD) {
            warnedHighCount = true;
            logger.warn(
              `[MeshCoreNative:${this.sourceId}] drainWaitingMessages has pulled >${MeshCoreNativeBackend.DRAIN_WARN_THRESHOLD} messages in one pass`,
            );
          }
        } else if (!this.drainPending) {
          break;
        }
      }
    } catch (err) {
      failed = true;
      // meshcore.js's uncorrelated global Ok/Err ack can reject
      // syncNextMessage() with NO argument when a concurrent command's Err
      // frame is misattributed to it (same as `share_contact` elsewhere in
      // this file). This handler is invoked fire-and-forget from a
      // `MsgWaiting` push (`void this.drainWaitingMessages()`), so letting a
      // TypeError escape here becomes a genuinely unhandled promise
      // rejection that crashes the whole process (#5102).
      const detail = err instanceof Error ? err.message : err == null ? 'no ack (uncorrelated Err)' : String(err);
      logger.warn(`[MeshCoreNative:${this.sourceId}] drainWaitingMessages threw: ${detail}`);
    } finally {
      if (this.drainSession === session) {
        const allowRetry = !failed || !isRetry || hadProgress;
        const shouldRetry = this.drainPending && this.connection === conn && allowRetry;
        this.drainInFlight = false;
        this.drainPending = false;
        if (shouldRetry) {
          void this.drainWaitingMessages(failed);
        }
      }
    }
  }

  private emitBridgeEvent(eventType: string, data: any): void {
    const evt: BridgeShapedEvent = { type: 'event', event_type: eventType, data };
    this.emit('event', evt);
  }

  // ---------------- command dispatch (bridge-shaped) ----------------

  /**
   * Drop-in replacement for `MeshCoreManager.sendBridgeCommand(cmd, params, timeout)`.
   * Returns a BridgeResponse-shaped object so the rest of MeshCoreManager
   * doesn't need to special-case the transport.
   */
  async sendCommand(cmd: string, params: Record<string, unknown>, timeoutMs: number = 30000): Promise<BridgeShapedResponse> {
    // Receive-only (#4547): belt-and-braces gate for any caller that reaches
    // this backend without going through MeshCoreManager.sendBridgeCommand
    // (e.g. a future Virtual Node caller, or the raw ANON_REQ/discover paths
    // inside dispatch()). Thrown before the try/catch below so it rejects
    // the promise instead of being swallowed into a {success:false} shape.
    if (this.receiveOnly && isRfBridgeCommand(cmd)) {
      throw new TxDisabledError(MESHCORE_RECEIVE_ONLY_MESSAGE);
    }
    const id = `${++this.commandSeq}`;
    try {
      const op = OTHER_PARAMS_COMMANDS.has(cmd)
        ? this.runOtherParamsOp(() => this.dispatch(cmd, params))
        : this.dispatch(cmd, params);
      const data = await this.withTimeout(op, timeoutMs, cmd);
      return { id, success: true, data };
    } catch (err) {
      return {
        id,
        success: false,
        error: err instanceof Error ? err.message : String(err),
        // #5588: a trace that ran out its wait says how long that was, so the
        // caller can tell "no reply" from every other failure.
        ...(err instanceof MeshCoreTraceTimeoutError
          ? { data: { timed_out: true, wait_ms: err.waitMs, suggested_timeout_ms: err.suggestedTimeoutMs } }
          : {}),
        // #6282: a raw send names its failure so the route can pick a status.
        ...(err instanceof MeshCoreRawSendError ? { data: { error_code: err.code } } : {}),
      };
    }
  }

  /**
   * One at a time for every command that rewrites SetOtherParams (#5773).
   *
   * CMD_SET_OTHER_PARAMS (38) carries five settings in one frame, so each
   * setter is a read-modify-write: read SelfInfo, patch one field, write all
   * five back. Run together, they all read the same old snapshot and the last
   * frame to arrive wins, undoing the others. The UI saved three telemetry
   * modes at once and only one stuck.
   *
   * The chain advances however an op settles, so a failure never wedges it.
   */
  private otherParamsChain: Promise<unknown> = Promise.resolve();

  private runOtherParamsOp<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.otherParamsChain.then(fn, fn);
    this.otherParamsChain = run.catch(() => undefined);
    return run;
  }

  private async withTimeout<T>(p: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    let to: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        p,
        new Promise<T>((_resolve, reject) => {
          to = setTimeout(() => {
            // withTimeout only rejects the CALLER's promise — it does not
            // cancel `p` or advance radioOpChain. If `label` isn't actually
            // the op holding the chain, name the real one so this failure
            // mode identifies itself instead of blaming whichever command
            // happened to be queued behind the stuck op (#5243).
            const head = this.radioOpHead;
            if (head && head !== label) {
              logger.warn(`[MeshCoreNative:${this.sourceId}] '${label}' timed out while radio-op '${head}' holds the chain — '${label}' never reached the serial port`);
            }
            reject(new Error(`Native command timeout: ${label}`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (to) clearTimeout(to);
    }
  }

  /**
   * Serializes "radio operations" that listen on UNCORRELATED device channels
   * on THIS connection — i.e. raw-frame commands whose only completion signal is
   * the shared, tag-less `Ok` / `Sent` / `Err` ack (discover_path, discover_nodes,
   * request_regions, set_device_time), and/or the shared `PUSH_CODE_BINARY_RESPONSE`
   * (0x8C) push (request_regions, request_telemetry). None of these carry a
   * correlation tag we can match on (CMD_SEND_ANON_REQ (57) via sendToRadioFrame
   * emits a Sent with a real expectedAckCrc, but the repeater's BinaryResponse
   * tag doesn't echo it — different tagging scheme from SendBinaryReq (50)), so
   * each handler grabs the *first* event it sees on its channel. If two such ops
   * overlap, one consumes the other's ack/reply — a stray `Err` false-rejects a
   * discovery, or a telemetry CayenneLPP body gets parsed as a region list.
   * Chaining them on a single per-instance promise guarantees exactly one is
   * listening at a time (#3722, #3725).
   *
   * This is a unified lock (issue #3725, option 2): one chain covers both the
   * command-ack window and the 0x8C reply window so there is a single mental
   * model. The tradeoff is that these admin/discovery/telemetry ops serialize
   * against each other on a connection; that is acceptable since they are
   * infrequent and short (the only long holder is request_regions' BinaryResponse
   * wait, which it must hold anyway to keep request_telemetry from stealing its
   * reply).
   *
   * The chain is an instance field, so it is inherently per-source: each source
   * owns its own MeshCoreNativeBackend (and physical connection), so this never
   * serializes across sources — only same-connection ops wait on each other.
   *
   * The chain only advances when `fn`'s promise settles, and sendCommand's outer
   * `withTimeout` does NOT settle it — that timeout rejects the CALLER's promise
   * without cancelling `fn` or advancing the chain. An op with no timer of its
   * own (nothing rejects/resolves until a device push arrives that never comes)
   * therefore parks the chain for the life of the connection: every later op
   * queued behind it sits in `.then()` and its executor — including the
   * `sendToRadioFrame` call that does the actual write — never runs (#5243).
   * `runExclusiveRadioOp` itself wraps `fn` in a backstop timeout so a stuck op
   * always eventually settles the chain, even if it has no timer of its own.
   *
   * NOTE: this does not lock *library* commands (e.g. send_message via
   * sendTextMessage), which can still emit an `Err` on the shared channel. The
   * fragile handlers above guard against that where they can — request_regions
   * ignores `Err` once `Sent` has arrived, so its multi-second reply wait is not
   * exposed to a foreign `Err`; the discover_nodes, discover_path and
   * set_device_time ack windows are sub-millisecond.
   */
  private radioOpChain: Promise<unknown> = Promise.resolve();
  /** Label of the radio op currently holding radioOpChain, or null when idle. */
  private radioOpHead: string | null = null;

  /**
   * Backstop for ops with no timer of their own. Must stay above the largest
   * inner timeout already in use by a runExclusiveRadioOp handler
   * (trace_path waits up to 60 s, see meshcoreFirmwareTimeout.ts) so it is a
   * safety net, not a behaviour change, for ops that already bound themselves.
   */
  private static readonly RADIO_OP_BACKSTOP_MS = MESHCORE_RADIO_OP_BACKSTOP_MS;

  /** How long to wait for the radio to answer a raw auto-add frame (58/59). */
  private static readonly AUTOADD_REPLY_TIMEOUT_MS = 4_000;

  /**
   * Send one raw auto-add frame and classify the answer from the raw 'rx' tap
   * (meshcore.js has no helper for 58/59). Call inside runExclusiveRadioOp.
   * `reply` = RESP_CODE_AUTOADD_CONFIG (25), `ok`/`err` = the generic acks,
   * `timeout` = silence. Err and timeout both mean "old firmware" to a reader.
   */
  private autoAddExchange(
    c: AnyConnection,
    frame: Uint8Array,
  ): Promise<AutoAddExchangeResult> {
    const K = this.constants!;
    const RESP_AUTOADD_CONFIG = 25;
    return new Promise((resolve) => {
      const done = (v: AutoAddExchangeResult) => {
        clearTimeout(timer);
        c.off('rx', onRx);
        resolve(v);
      };
      const onRx = (f: Uint8Array) => {
        if (!f || f.length < 1) return;
        if (f[0] === RESP_AUTOADD_CONFIG && f.length >= 3) {
          done({ kind: 'reply', config: f[1], maxHops: f[2] });
        } else if (f[0] === K.ResponseCodes.Ok) {
          done({ kind: 'ok' });
        } else if (f[0] === K.ResponseCodes.Err) {
          done({ kind: 'err' });
        }
      };
      const timer = setTimeout(() => done({ kind: 'timeout' }), MeshCoreNativeBackend.AUTOADD_REPLY_TIMEOUT_MS);
      c.on('rx', onRx);
      void c.sendToRadioFrame(frame);
    });
  }

  /**
   * Send one frame and wait for the first reply `accept` recognises, or an Err
   * (reported with its code byte), or silence. Call inside runExclusiveRadioOp.
   * Frames on the 'rx' tap may be number[] (serial/TCP) or Uint8Array.
   */
  private frameExchange<T>(
    c: AnyConnection,
    frame: Uint8Array,
    accept: (f: Uint8Array) => T | undefined,
    timeoutMs: number,
  ): Promise<{ kind: 'reply'; value: T } | { kind: 'err'; code: number | null } | { kind: 'timeout' }> {
    const K = this.constants!;
    return new Promise((resolve) => {
      type R = { kind: 'reply'; value: T } | { kind: 'err'; code: number | null } | { kind: 'timeout' };
      const done = (v: R) => {
        clearTimeout(timer);
        c.off('rx', onRx);
        resolve(v);
      };
      const onRx = (raw: Uint8Array | number[]) => {
        if (!raw || raw.length < 1) return;
        const f = Uint8Array.from(raw);
        if (f[0] === K.ResponseCodes.Err) {
          done({ kind: 'err', code: f.length > 1 ? f[1] : null });
          return;
        }
        const v = accept(f);
        if (v !== undefined) done({ kind: 'reply', value: v });
      };
      const timer = setTimeout(() => done({ kind: 'timeout' }), timeoutMs);
      c.on('rx', onRx);
      void c.sendToRadioFrame(frame);
    });
  }

  /**
   * Send one CMD_RUN_CLI_COMMAND (66) frame and wait for RESP_CODE_CLI_REPLY
   * (29), whose body is the reply text. Call inside runExclusiveRadioOp.
   * Firmware before protocol v14 answers Err (unknown command).
   */
  private cliExchange(
    c: AnyConnection,
    command: string,
    timeoutMs: number,
  ): Promise<{ kind: 'reply'; text: string } | { kind: 'err' } | { kind: 'timeout' }> {
    const K = this.constants!;
    const CMD_RUN_CLI_COMMAND = 66;
    const RESP_CODE_CLI_REPLY = 29;
    const body = new TextEncoder().encode(command);
    const frame = new Uint8Array(1 + body.length);
    frame[0] = CMD_RUN_CLI_COMMAND;
    frame.set(body, 1);
    return new Promise((resolve) => {
      const done = (v: { kind: 'reply'; text: string } | { kind: 'err' } | { kind: 'timeout' }) => {
        clearTimeout(timer);
        c.off('rx', onRx);
        resolve(v);
      };
      const onRx = (f: Uint8Array) => {
        if (!f || f.length < 1) return;
        if (f[0] === RESP_CODE_CLI_REPLY) {
          // Serial/TCP frames are plain number[]: copy before decoding.
          done({ kind: 'reply', text: new TextDecoder().decode(Uint8Array.from(f).subarray(1)) });
        } else if (f[0] === K.ResponseCodes.Err) {
          done({ kind: 'err' });
        }
      };
      const timer = setTimeout(() => done({ kind: 'timeout' }), timeoutMs);
      c.on('rx', onRx);
      void c.sendToRadioFrame(frame);
    });
  }

  /** Bridge-shaped auto-add payload; `config === null` means unsupported. */
  private autoAddToData(config: number | null, maxHops: number) {
    const cfg = config ?? 0;
    return {
      supported: config !== null,
      overwrite_oldest: (cfg & 0x01) !== 0,
      types: {
        chat: (cfg & 0x02) !== 0,
        repeater: (cfg & 0x04) !== 0,
        room: (cfg & 0x08) !== 0,
        sensor: (cfg & 0x10) !== 0,
      },
      max_hops: config === null ? 0 : maxHops,
    };
  }

  private runExclusiveRadioOp<T>(fn: () => Promise<T>, label = 'radio-op'): Promise<T> {
    const bounded = (): Promise<T> => {
      this.radioOpHead = label;
      return new Promise<T>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          logger.warn(`[MeshCoreNative:${this.sourceId}] radio-op '${label}' did not settle within ${MeshCoreNativeBackend.RADIO_OP_BACKSTOP_MS}ms — releasing the chain`);
          reject(new Error(`Radio op timeout: ${label}`));
        }, MeshCoreNativeBackend.RADIO_OP_BACKSTOP_MS);
        fn().then(
          (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } },
          (e) => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } },
        );
      }).finally(() => {
        if (this.radioOpHead === label) this.radioOpHead = null;
      });
    };
    // Run after whatever is already queued, regardless of how it settled
    // (using `bounded` for both handlers means a prior rejection still
    // releases us).
    const run = this.radioOpChain.then(bounded, bounded);
    // Advance the chain to this op's completion. Swallow settlement here so the
    // chain never carries an unhandled rejection — the caller still receives
    // `run` (and its rejection) directly.
    this.radioOpChain = run.then(() => {}, () => {});
    return run;
  }

  /**
   * Serializes remote status requests (library `getStatus`) on THIS connection
   * and dedupes concurrent requests for the same contact.
   *
   * The vendored meshcore.js `getStatus()` registers a `.once` listener on the
   * SHARED, tag-less `StatusResponse` push event and only keeps the response
   * whose `pubKeyPrefix` matches the request. When multiple `getStatus` calls
   * are in flight on one connection, a single arriving `StatusResponse` fires
   * EVERY pending once-listener: the matching one resolves, while all the others
   * log `"onStatusResponsePush is not for this status request, ignoring..."`,
   * get consumed by `.once`, and then hang until their own timeout. That is the
   * self-amplifying log burst + spurious timeouts in #3815 — cannibalized
   * requests pile up while new ones keep arriving from the repeater stats panel.
   *
   * Fix: only one status request may listen at a time. Distinct contacts chain
   * through a per-instance promise (so the second waits for the first to settle),
   * and concurrent requests for the SAME contact share the single in-flight
   * promise instead of issuing a second request.
   *
   * Per-instance (per-source/per-connection) by construction — each source owns
   * its own backend + physical connection, so this never serializes across
   * sources. The lock always releases (the in-flight entry is cleared in a
   * `finally`, and the chain advances regardless of how the op settled), so a
   * reject/timeout in one request never wedges the queue.
   */
  private statusOpChain: Promise<unknown> = Promise.resolve();
  private inFlightStatus = new Map<string, Promise<any>>();

  private getStatusSerialized(connection: AnyConnection, publicKey: Uint8Array): Promise<any> {
    const keyHex = bytesToHex(publicKey);

    // In-flight dedupe: a concurrent request for the same contact shares the
    // single outstanding StatusResponse request instead of issuing a second.
    const existing = this.inFlightStatus.get(keyHex);
    if (existing) return existing;

    // Serialize distinct requests so only one StatusResponse listener is active
    // at a time. Chain after whatever is queued, regardless of how it settled
    // (using the same fn for both handlers means a prior rejection still
    // releases the queue).
    const issue = () => connection.getStatus(publicKey);
    const tracked = this.statusOpChain.then(issue, issue).finally(() => {
      this.inFlightStatus.delete(keyHex);
    });
    // Advance the chain to this op's completion. Swallow settlement here so the
    // chain never carries an unhandled rejection — callers still receive
    // `tracked` (and its rejection) directly.
    this.statusOpChain = tracked.then(() => {}, () => {});
    this.inFlightStatus.set(keyHex, tracked);
    return tracked;
  }

  private async dispatch(cmd: string, params: Record<string, unknown>): Promise<any> {
    if (!this.connection || !this.constants) {
      throw new Error('Native backend not connected');
    }
    const c = this.connection;
    const K = this.constants;

    switch (cmd) {
      case 'get_self_info':
        return this.selfInfoToBridgeShape();

      case 'get_contacts': {
        const contacts: any[] = await c.getContacts();
        return contacts.map((ct) => {
          // ct.outPathLen is the packed wire byte (same format as OTA path_len),
          // read signed by meshcore.js. decodeOutPathLen unsigns it and splits
          // it into a byte count + hop width for formatOutPath (#5554: 3-byte
          // paths used to arrive negative and read as OUT_PATH_UNKNOWN).
          const decoded = decodeOutPathLen(ct.outPathLen as number);
          const { outPathHex, pathLen } = decoded === undefined
            ? formatOutPath(ct.outPath, undefined)
            : decoded === null
              ? { outPathHex: null, pathLen: null }
              : formatOutPath(ct.outPath, decoded.byteCount, decoded.hopHashBytes);
          // ContactInfo.flags bit 0 (mask 0x01) is the firmware "favourite"
          // bit; the upper bits are per-contact telemetry permissions. Surface
          // both so the manager can mirror the device favourite into
          // meshcore_nodes.isFavorite and preserve the upper bits on write.
          const flags = typeof ct.flags === 'number' ? ct.flags : 0;
          return {
            public_key: bytesToHex(ct.publicKey),
            adv_name: ct.advName,
            name: ct.advName,
            adv_type: ct.type,
            latitude: fixedToDegrees(ct.advLat),
            longitude: fixedToDegrees(ct.advLon),
            last_advert: ct.lastAdvert,
            // Companion-clock time it last heard this contact (#5339).
            last_mod: ct.lastMod,
            out_path: outPathHex,
            path_len: pathLen,
            flags,
            favorite: (flags & 0x01) === 0x01,
          };
        });
      }

      case 'reset_path': {
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Reset-path target not found');
        await c.resetPath(publicKey);
        return { ok: true };
      }

      case 'discover_path': {
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Discover-path target not found');
        if (publicKey.length !== 32) {
          throw new Error(`Expected 32-byte public key, got ${publicKey.length}`);
        }
        // CMD_SEND_PATH_DISCOVERY_REQ (firmware opcode 52) is not in
        // meshcore.js, so we build and send the raw frame directly.
        // Frame format: [52, 0x00, ...pubkey(32 bytes)]
        const frame = new Uint8Array(2 + publicKey.length);
        frame[0] = 52;
        frame[1] = 0x00;
        frame.set(publicKey, 2);
        // Serialize the Sent/Err command-ack window against other radio ops on
        // this connection — see runExclusiveRadioOp.
        // RESP_CODE_SENT = [code][is_flood u8][tag u32 LE][suggested_timeout_ms u32 LE];
        // meshcore.js parses bytes 6-9 as `estTimeout` (#5508).
        const suggestedTimeoutMs = await this.runExclusiveRadioOp(() => new Promise<number>((resolve, reject) => {
          const onSent = (resp?: { estTimeout?: unknown }) => {
            c.off(this.constants!.ResponseCodes.Sent, onSent);
            c.off(this.constants!.ResponseCodes.Err, onErr);
            const est = resp?.estTimeout;
            resolve(typeof est === 'number' && Number.isFinite(est) && est > 0 ? est : 0);
          };
          const onErr = () => {
            c.off(this.constants!.ResponseCodes.Sent, onSent);
            c.off(this.constants!.ResponseCodes.Err, onErr);
            reject(new Error('Device rejected path discovery request'));
          };
          c.once(this.constants!.ResponseCodes.Sent, onSent);
          c.once(this.constants!.ResponseCodes.Err, onErr);
          c.sendToRadioFrame(frame);
        }), 'discover_path');
        return { ok: true, suggested_timeout_ms: suggestedTimeoutMs };
      }

      case 'discover_nodes': {
        // CMD_SEND_CONTROL_DATA (firmware opcode 55, v8+) with a
        // CTL_TYPE_NODE_DISCOVER_REQ control payload. Not in meshcore.js, so
        // we build the raw frame. The firmware sends this zero-hop, so only
        // nodes in DIRECT radio range hear it and respond (also zero-hop).
        // Frame: [55, control_type, filter, tag(4B LE)]
        //   control_type = 0x80 (NODE_DISCOVER_REQ); bit 0 = prefix_only.
        //   We leave bit 0 clear so responders return their FULL public key.
        //   filter = bitmask of (1 << ADV_TYPE) selecting which node types reply.
        // Responses arrive asynchronously as 0x8E pushes (see wirePushEvents).
        const filter = Number(params.filter) & 0xff;
        const tag = (Number(params.tag) >>> 0) || 0;
        const frame = new Uint8Array(2 + 1 + 4);
        frame[0] = 55; // CMD_SEND_CONTROL_DATA
        frame[1] = 0x80; // CTL_TYPE_NODE_DISCOVER_REQ, prefix_only = false
        frame[2] = filter;
        frame[3] = tag & 0xff;
        frame[4] = (tag >>> 8) & 0xff;
        frame[5] = (tag >>> 16) & 0xff;
        frame[6] = (tag >>> 24) & 0xff;
        // The firmware acks CMD_SEND_CONTROL_DATA with an OK frame (not Sent).
        // Serialize the Ok/Err command-ack window against other radio ops on
        // this connection — see runExclusiveRadioOp.
        await this.runExclusiveRadioOp(() => new Promise<void>((resolve, reject) => {
          // Set the pending tag inside the lock, right before sending, so a
          // discovery queued behind a running one can't clobber its tag while
          // the running one's 0x8E responses are still arriving.
          this.pendingDiscoverTag = tag;
          const onOk = () => {
            c.off(this.constants!.ResponseCodes.Ok, onOk);
            c.off(this.constants!.ResponseCodes.Err, onErr);
            resolve();
          };
          const onErr = () => {
            c.off(this.constants!.ResponseCodes.Ok, onOk);
            c.off(this.constants!.ResponseCodes.Err, onErr);
            reject(new Error('Device rejected node discovery request'));
          };
          c.once(this.constants!.ResponseCodes.Ok, onOk);
          c.once(this.constants!.ResponseCodes.Err, onErr);
          c.sendToRadioFrame(frame);
        }), 'discover_nodes');
        return { ok: true };
      }

      case 'request_regions': {
        // Ask a repeater/room-server for its allowed region/scope list (#3667
        // phase 3). Sends CMD_SEND_ANON_REQ (57) with the "regions" sub-type
        // (0x01); the node replies with PUSH_CODE_BINARY_RESPONSE (0x8C)
        // carrying clock(4 LE) + a NUL-terminated, comma-separated ASCII list
        // of region names (the wildcard '*' is the legacy null region). This
        // command isn't in meshcore.js, so we build the raw frame and match the
        // reply by tag, mirroring the library's sendBinaryRequest().
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey || publicKey.length !== 32) {
          throw new Error('request_regions: repeater public key not found');
        }
        const timeoutMs = Number(params.timeout_ms) || 15_000;
        const K = this.constants!;
        // Frame: [57][pubkey:32][0x01 regions][0x00 reply_path_len → flood reply]
        const frame = new Uint8Array(1 + 32 + 2);
        frame[0] = 57; // CMD_SEND_ANON_REQ
        frame.set(publicKey, 1);
        frame[33] = 0x01; // ANON_REQ_TYPE_REGIONS
        frame[34] = 0x00; // reply_path_len = 0

        // Serialize the Sent/Err ack AND the 0x8C reply window against other
        // radio ops on this connection — see runExclusiveRadioOp.
        const responseData: Uint8Array = await this.runExclusiveRadioOp(() => new Promise<Uint8Array>((resolve, reject) => {
          let sentReceived = false;
          let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
            cleanup();
            reject(new Error('request_regions timed out'));
          }, timeoutMs);
          const onSent = (_r: any) => {
            sentReceived = true;
          };
          const onResp = (r: any) => {
            // Wait for the Sent ack before accepting any BinaryResponse.
            if (!sentReceived) return;
            // A telemetry subscription push is never our reply (#6695).
            if (this.telemetryPushTags.has(Number(r?.tag) >>> 0)) return;
            // No tag check: CMD_SEND_ANON_REQ (57) uses sendToRadioFrame, and
            // the Sent ack's expectedAckCrc does NOT match the BinaryResponse's
            // tag (ANON_REQ uses a different tagging scheme than SendBinaryReq
            // (50)). The runExclusiveRadioOp lock serializes all radio ops so
            // the first BinaryResponse after Sent is guaranteed to be ours
            // (#3734).
            cleanup();
            resolve((r?.responseData ?? new Uint8Array()) as Uint8Array);
          };
          const onErr = () => {
            // An Err pertains to OUR send only until the device acks it with
            // Sent. Once Sent has arrived, any Err on this shared, tag-less
            // channel belongs to a different command (incl. unlocked library
            // commands like send_message) — ignore it so a foreign failure can't
            // false-reject our multi-second BinaryResponse wait (#3725).
            if (sentReceived) return;
            cleanup();
            reject(new Error('Device rejected regions request'));
          };
          function cleanup() {
            if (timer) { clearTimeout(timer); timer = null; }
            c.off(K.ResponseCodes.Sent, onSent);
            c.off(K.PushCodes.BinaryResponse, onResp);
            c.off(K.ResponseCodes.Err, onErr);
          }
          // Sent: `once` — exactly one Sent ack per frame send.
          // BinaryResponse: `on` (not `once`) so the listener isn't consumed
          // before our actual reply arrives; cleanup removes it on resolve/fail.
          c.once(K.ResponseCodes.Sent, onSent);
          c.on(K.PushCodes.BinaryResponse, onResp);
          c.once(K.ResponseCodes.Err, onErr);
          void c.sendToRadioFrame(frame);
        }), 'request_regions');

        // Parse: clock(4 LE) + NUL-terminated, comma-separated ASCII names.
        const buf = Buffer.from(responseData);
        const clock = buf.length >= 4 ? buf.readUInt32LE(0) : 0;
        let end = buf.indexOf(0, 4);
        if (end < 0) end = buf.length;
        const namesStr = buf.length > 4 ? buf.toString('ascii', 4, end) : '';
        // Defense-in-depth on top of the 0x8C serialization: a genuine regions
        // reply is printable ASCII. If a stray non-regions binary payload ever
        // reached us, its control/high bytes would survive the split — drop any
        // such token rather than render garbage region chips.
        const regions = namesStr
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && /^[\x20-\x7e]+$/.test(s));
        return { ok: true, clock, regions };
      }

      case 'request_owner': {
        // Ask a repeater/room-server for its node name via an UNAUTHENTICATED
        // ANON_REQ OWNER (sub-type 0x02) — firmware simple_repeater
        // `handleAnonOwnerReq` replies with PUSH_CODE_BINARY_RESPONSE (0x8C)
        // carrying clock(4 LE) + "node_name\nowner_info" (NUL-terminated ASCII).
        // Same tag-less transport as request_regions (above); the OWNER branch is
        // likewise gated on `packet->isRouteDirect()`, so callers must install a
        // direct out_path first (see meshcoreManager.fetchOwnerName). This is the
        // no-admin path to a discovered repeater's name (#3820).
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey || publicKey.length !== 32) {
          throw new Error('request_owner: repeater public key not found');
        }
        const timeoutMs = Number(params.timeout_ms) || 15_000;
        const K = this.constants!;
        // Frame: [57][pubkey:32][0x02 owner][0x00 reply_path_len → flood reply]
        const frame = new Uint8Array(1 + 32 + 2);
        frame[0] = 57; // CMD_SEND_ANON_REQ
        frame.set(publicKey, 1);
        frame[33] = 0x02; // ANON_REQ_TYPE_OWNER
        frame[34] = 0x00; // reply_path_len = 0

        // Serialize the Sent/Err ack AND the 0x8C reply window against other
        // radio ops on this connection (mirrors request_regions; #3725/#3734).
        const responseData: Uint8Array = await this.runExclusiveRadioOp(() => new Promise<Uint8Array>((resolve, reject) => {
          let sentReceived = false;
          let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
            cleanup();
            reject(new Error('request_owner timed out'));
          }, timeoutMs);
          const onSent = (_r: any) => {
            sentReceived = true;
          };
          const onResp = (r: any) => {
            if (!sentReceived) return;
            if (this.telemetryPushTags.has(Number(r?.tag) >>> 0)) return; // #6695
            cleanup();
            resolve((r?.responseData ?? new Uint8Array()) as Uint8Array);
          };
          const onErr = () => {
            if (sentReceived) return;
            cleanup();
            reject(new Error('Device rejected owner request'));
          };
          function cleanup() {
            if (timer) { clearTimeout(timer); timer = null; }
            c.off(K.ResponseCodes.Sent, onSent);
            c.off(K.PushCodes.BinaryResponse, onResp);
            c.off(K.ResponseCodes.Err, onErr);
          }
          c.once(K.ResponseCodes.Sent, onSent);
          c.on(K.PushCodes.BinaryResponse, onResp);
          c.once(K.ResponseCodes.Err, onErr);
          void c.sendToRadioFrame(frame);
        }), 'request_owner');

        // Parse: clock(4 LE) + NUL-terminated "node_name\nowner_info" (ASCII).
        // The companion strips the firmware's leading 4-byte sender_timestamp
        // tag (same as regions), so the host payload begins at the clock.
        const buf = Buffer.from(responseData);
        const clock = buf.length >= 4 ? buf.readUInt32LE(0) : 0;
        let end = buf.indexOf(0, 4);
        if (end < 0) end = buf.length;
        const ownerStr = buf.length > 4 ? buf.toString('utf8', 4, end) : '';
        // First line is the node name; the rest is free-form owner_info. Keep
        // only printable chars so a stray binary payload can't render garbage.
        const name = ownerStr.split('\n')[0].trim();
        const cleanName = /^[\x20-\x7e]+$/.test(name) ? name : '';
        return { ok: true, clock, name: cleanName };
      }

      case 'trace_path': {
        const pathBytes = params.path as Uint8Array | number[] | undefined;
        if (!pathBytes || (Array.isArray(pathBytes) ? pathBytes.length : pathBytes.byteLength) === 0) {
          throw new Error('trace_path requires a non-empty path');
        }
        const path = pathBytes instanceof Uint8Array ? pathBytes : Uint8Array.from(pathBytes);
        // CMD_SEND_TRACE_PATH's flags byte packs the per-hop hash width as
        // `1 << (flags & 0x03)` bytes (companion_radio/MyMesh.cpp), so only
        // 1- and 2-byte hops are representable (path_sz 0/1); the caller
        // rejects other widths before reaching here.
        const hashBytes = Number(params.path_hash_bytes) || 1;
        if (hashBytes !== 1 && hashBytes !== 2) {
          throw new Error(`trace_path: unsupported hop hash width ${hashBytes} (device only supports 1 or 2 bytes/hop)`);
        }
        if (path.length % hashBytes !== 0) {
          throw new Error(`trace_path: path length ${path.length} is not a multiple of hop hash width ${hashBytes}`);
        }
        const pathSz = hashBytes === 2 ? 1 : 0;

        // The pinned meshcore.js's sendCommandSendTracePath() hardcodes
        // flags=0, so any cached path wider than 1 byte/hop gets misread by
        // the firmware as twice as many 1-byte hops and the trace times out
        // (#4786). Build the frame ourselves so we can set the real width:
        // [SendTracePath][tag:4 LE][auth:4 LE][flags][path bytes].
        // The manager picks the tag so it can log the attempt before the reply
        // (#6276); it is the same 4 random bytes on air, only chosen one layer up.
        const requestedTag = params.tag;
        const tag = typeof requestedTag === 'number' && Number.isInteger(requestedTag) && requestedTag >= 0 && requestedTag <= 0xffff_ffff
          ? requestedTag
          : Math.floor(Math.random() * 0x1_0000_0000);
        this.ownTraceTags.set(tag, Date.now() + OWN_TRACE_TAG_TTL_MS);
        const frame = Buffer.alloc(1 + 4 + 4 + 1 + path.length);
        frame.writeUInt8(K.CommandCodes.SendTracePath, 0);
        frame.writeUInt32LE(tag, 1);
        frame.writeUInt32LE(0, 5); // auth
        frame.writeUInt8(pathSz, 9);
        Buffer.from(path).copy(frame, 10);

        // Guarantees the swap below can't bleed into a queued trace_path (or
        // any other radio op waiting on this connection's lock): a call
        // queued behind this one only starts its own executor — and its own
        // patch/restore — after cleanup() has already restored this call's
        // handler. Patching outside runExclusiveRadioOp would let a second
        // call's synchronous dispatch-time patch land before this call's own
        // send/reply window, which is only serialized against *sends*, not
        // against arbitrary property writes on `c`.
        //
        // Reply wait (#5588): an explicit `timeout_ms` wins. Otherwise we wait
        // the no-hint default until the Sent ack arrives, then re-arm from the
        // firmware's own estimate (meshcoreFirmwareTimeout.ts). The deadline
        // counts from the send, so the total never passes the policy maximum.
        const explicitTimeoutMs = Number(params.timeout_ms) > 0 ? Number(params.timeout_ms) : undefined;
        const result = await this.runExclusiveRadioOp(() => new Promise<TraceDataResponse>((resolve, reject) => {
          // The library's own onTraceDataPush() also mis-parses multi-byte
          // replies: it reads `pathSnrs` as `pathLen` bytes (the raw hash
          // byte count) instead of the hop count (`pathLen >> path_sz`), so
          // for 2-byte hops it reads into `lastSnr` and desyncs the payload.
          // Install a corrected parser for exactly this request's window.
          const originalOnTraceDataPush = c.onTraceDataPush;
          c.onTraceDataPush = (bufferReader: TraceDataBufferReader) => {
            c.emit(K.PushCodes.TraceData, parseTraceDataPush(bufferReader));
          };

          // Own timeout (mirrors request_owner/request_regions above): a
          // trace that never gets Sent/TraceData/Err back must still settle
          // this promise, or runExclusiveRadioOp's chain — and every other
          // radio op queued on this connection — would stall forever behind
          // it. Kept comfortably under sendCommand's outer timeout so this
          // fires first and always releases the lock via cleanup().
          const startedAt = Date.now();
          let waitMs = meshcoreTraceWaitMs(0, explicitTimeoutMs);
          let suggestedTimeoutMs = 0;
          const onTimeout = () => {
            // Keep the corrected parser in place: a reply that lands after
            // this point must still parse cleanly (the library's parser
            // over-reads a multi-byte reply and throws). With no listener
            // left, the late reply is dropped. The trace is never resent.
            cleanup(false);
            logger.debug(`[MeshCoreNative:${this.sourceId}] trace_path: no reply within ${waitMs}ms (firmware estimate ${suggestedTimeoutMs}ms)`);
            reject(new MeshCoreTraceTimeoutError(waitMs, suggestedTimeoutMs));
          };
          let timer = setTimeout(onTimeout, waitMs);
          // RESP_CODE_SENT = [code][is_flood u8][tag u32 LE][suggested_timeout_ms u32 LE];
          // meshcore.js reads the tag as `expectedAckCrc` and the estimate as
          // `estTimeout`. Match the tag so another command's Sent on the
          // shared channel cannot set this trace's wait.
          const onSent = (resp?: { expectedAckCrc?: unknown; estTimeout?: unknown }) => {
            if (resp?.expectedAckCrc !== tag) return;
            c.off(K.ResponseCodes.Sent, onSent);
            suggestedTimeoutMs = meshcoreSuggestedTimeoutMs(resp?.estTimeout);
            if (explicitTimeoutMs !== undefined) return;
            waitMs = meshcoreTraceWaitMs(suggestedTimeoutMs);
            clearTimeout(timer);
            timer = setTimeout(onTimeout, Math.max(0, startedAt + waitMs - Date.now()));
          };
          const onTraceData = (response: TraceDataResponse) => {
            if (response.tag !== tag) return;
            cleanup();
            resolve(response);
          };
          const onErr = () => {
            cleanup();
            reject(new Error('Device rejected trace-path request'));
          };
          function cleanup(restoreParser = true) {
            clearTimeout(timer);
            c.off(K.PushCodes.TraceData, onTraceData);
            c.off(K.ResponseCodes.Err, onErr);
            c.off(K.ResponseCodes.Sent, onSent);
            if (restoreParser) c.onTraceDataPush = originalOnTraceDataPush;
          }
          c.on(K.PushCodes.TraceData, onTraceData);
          c.on(K.ResponseCodes.Sent, onSent);
          c.once(K.ResponseCodes.Err, onErr);
          void c.sendToRadioFrame(frame);
        }), 'trace_path');
        return {
          ok: true,
          pathLen: result.pathLen,
          flags: result.flags,
          pathSnrs: Array.from(result.pathSnrs as Uint8Array),
          lastSnr: result.lastSnr,
        };
      }

      case 'share_contact': {
        // Broadcasts the contact's saved advert as a zero-hop frame so
        // nearby nodes can pick it up. Wraps the firmware's
        // CMD_SHARE_CONTACT (companion protocol opcode 16); device does
        // not mutate the contact, it just retransmits the advert.
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Share-contact target not found');
        try {
          await c.shareContact(publicKey);
        } catch (err) {
          // meshcore.js rejects this promise with NO argument when the firmware
          // returns an Err response (connection.js shareContact onErr → reject()),
          // so `err` is typically undefined. Surface an actionable message
          // instead of letting `String(undefined)` propagate up the chain.
          const detail = err instanceof Error ? err.message : err == null ? '' : String(err);
          throw new Error(
            detail
              ? `Device rejected share-contact: ${detail}`
              : 'Device rejected share-contact — the firmware may not support CMD_SHARE_CONTACT (opcode 16)',
            { cause: err },
          );
        }
        return { ok: true };
      }

      case 'set_out_path': {
        // Manually push a forwarding route into the device's contact
        // record via CMD_ADD_UPDATE_CONTACT (opcode 9). Stale hops silently
        // drop direct sends, so this is gated behind the advanced toggle at
        // the route layer.
        //
        // `out_path` is the parsed Uint8Array of hop hashes
        // (hop_count * hash_bytes, 0..64 bytes). `hash_bytes` (1/2/3) is the
        // per-hop hash width; the firmware stores it packed in the top 2
        // bits of out_path_len (= ((hash_bytes-1)<<6) | hop_count) — the
        // same encoding it uses for OTA packets. meshcore.js's
        // setContactPath() only ever writes a PLAIN byte count (correct only
        // for 1-byte hops), so for 2/3-byte widths we bypass it and call
        // addOrUpdateContact() directly with a hand-packed length. Caller is
        // responsible for validating lengths; we just forward.
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Set-out-path target not found');
        const pathBytes = params.out_path as Uint8Array | number[] | undefined;
        if (!pathBytes) throw new Error('set_out_path requires out_path bytes');
        const path = pathBytes instanceof Uint8Array ? pathBytes : Uint8Array.from(pathBytes);
        if (path.length > 64) {
          throw new Error(`out_path too long: ${path.length} > 64`);
        }
        const hashBytesRaw = params.hash_bytes;
        const hashBytes = hashBytesRaw === 2 || hashBytesRaw === 3 ? hashBytesRaw : 1;
        if (path.length % hashBytes !== 0) {
          throw new Error(`out_path length ${path.length} not a multiple of hash_bytes ${hashBytes}`);
        }
        // Expected stored `out_path_len` after the write. For hash_bytes===1
        // the library writes a plain byte count, which equals the packed value
        // (hash-size bits are 0). For 2/3-byte widths it's the packed encoding.
        const hopCount = path.length / hashBytes;
        const expectedLen = path.length === 0
          ? 0
          : hashBytes === 1
            ? path.length
            : (((hashBytes - 1) << 6) | (hopCount & 0x3f));

        // #4631: CMD_ADD_UPDATE_CONTACT resolves on meshcore.js's tag-less,
        // uncorrelated global `Ok`/`Err` ack. On a busy WiFi companion a
        // concurrent command's `Err` cannibalises this write's ack and rejects
        // it even though the device stored the path — the "always fails, path
        // never set" symptom. So (a) serialize the whole read-modify-write on
        // the shared-ack lock every other uncorrelated op uses, and (b) do NOT
        // trust the ack: swallow a write rejection and confirm by re-reading the
        // contact. The device's stored out_path is the ground truth — a genuine
        // firmware reject leaves it empty and still surfaces as a failure.
        //
        // Own inner timeout: none of getContacts()/setContactPath()/
        // addOrUpdateContact() carry a timer, so a missed device push here
        // would otherwise park radioOpChain until runExclusiveRadioOp's
        // backstop fires (#5243) — bound it the same way request_owner does.
        const setOutPathTimeoutMs = Number(params.timeout_ms) || 15_000;
        const verified = await this.runExclusiveRadioOp(async () => this.withTimeout((async () => {
          const before = (await c.getContacts()) as RawDeviceContact[];
          const contact = before.find((ct) => bytesToHex(ct.publicKey) === bytesToHex(publicKey));
          if (!contact) throw new Error('Set-out-path target not in device contact list');

          try {
            if (hashBytes === 1) {
              // Default width: keep the proven library path (its plain byte
              // count == packed length when the hash-size bits are 0).
              await c.setContactPath(contact, path);
            } else {
              // Multi-byte width: pack out_path_len ourselves.
              const outPath = new Uint8Array(64);
              outPath.set(path.subarray(0, Math.min(path.length, 64)));
              await c.addOrUpdateContact(
                contact.publicKey,
                contact.type,
                contact.flags,
                expectedLen,
                outPath,
                contact.advName,
                contact.lastAdvert,
                contact.advLat,
                contact.advLon,
              );
            }
          } catch (writeErr) {
            // The ack may have been a foreign `Err` (cannibalised) rather than a
            // real device rejection — the read-back below is authoritative, so
            // don't fail here. meshcore.js rejects with NO argument in this
            // case (same as `share_contact` above), so don't assume
            // `writeErr` is an Error — reading `.message` off `undefined`
            // would throw inside this catch block (#5102).
            const detail = writeErr instanceof Error ? writeErr.message : writeErr == null ? 'no ack (uncorrelated Err)' : String(writeErr);
            logger.debug(
              `[MeshCore] set_out_path write ack errored for ${bytesToHex(publicKey)} (${detail}); verifying via read-back`,
            );
          }

          const after = (await c.getContacts()) as RawDeviceContact[];
          const updated = after.find((ct) => bytesToHex(ct.publicKey) === bytesToHex(publicKey));
          // meshcore.js reads out_path_len as Int8: a 3-byte width (0x80|hops)
          // arrives negative, so compare the unsigned wire byte (#5554).
          return !!updated
            && (updated.outPathLen & 0xff) === expectedLen
            && bytesToHex(updated.outPath.subarray(0, path.length)) === bytesToHex(path);
        })(), setOutPathTimeoutMs, 'set_out_path'), 'set_out_path');

        if (!verified) {
          // Read-back shows the device did not persist the path — a genuine
          // failure (not a lost ack). Surfaced to the caller as a hard error.
          throw new Error('set_out_path not confirmed on device: read-back shows the path was not stored');
        }
        return { ok: true, verified: true };
      }

      case 'set_contact_favorite': {
        // Set/clear the firmware "favourite" bit (ContactInfo.flags bit 0,
        // mask 0x01) on an existing device contact via CMD_ADD_UPDATE_CONTACT
        // (opcode 9). The firmware's contact-table eviction skips favourited
        // contacts (BaseChatMesh.cpp), so this is what actually protects a
        // node from being dropped when the table fills — MeshMonitor's local
        // meshcore_nodes.isFavorite column alone never did (#4838).
        //
        // Read-modify-write: bit 0 is the favourite flag, bits 1..7 are the
        // per-contact telemetry-permission bits (firmware reads them as
        // `flags >> 1`), so we preserve the existing flags byte and only
        // toggle the LSB. addOrUpdateContact overwrites ALL contact fields, so
        // we re-send the record's current type/path/name/advert/coords
        // unchanged (same pattern as set_out_path). Local serial write — it
        // updates the saved contact table and puts nothing on the radio.
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Set-favorite target not found');
        const favorite = params.favorite === true;
        const contacts = (await c.getContacts()) as RawDeviceContact[];
        const targetHex = bytesToHex(publicKey);
        const contact = contacts.find((ct) => bytesToHex(ct.publicKey) === targetHex);
        if (!contact) {
          // Not in the device table (never synced, or already evicted). We
          // can't set a flag on a record that doesn't exist — surface it so
          // the caller keeps the local star but knows the device isn't
          // protecting the contact yet.
          throw new Error('Favorite target not in device contact list');
        }
        const { flags } = await this.applyContactFavorite(contact, favorite);
        return { ok: true, favorite, flags };
      }

      case 'set_contacts_favorite': {
        // Batch variant used by reconcileDeviceFavorites: fetch the device
        // contact list ONCE, then apply many favourite toggles — instead of a
        // separate getContacts() round-trip per contact when several favourites
        // need re-asserting at once (e.g. right after a contact-table rebuild).
        // Same read-modify-write semantics as set_contact_favorite. Contacts
        // not on the device are reported in `missing` rather than throwing, so
        // one evicted entry doesn't abort the rest of the batch.
        const updates = Array.isArray(params.favorites)
          ? (params.favorites as Array<{ public_key: string; favorite: boolean }>)
          : [];
        const contacts = (await c.getContacts()) as RawDeviceContact[];
        const byHex = new Map(contacts.map((ct) => [bytesToHex(ct.publicKey), ct]));
        let updated = 0;
        const missing: string[] = [];
        for (const u of updates) {
          const hex = (u.public_key ?? '').toLowerCase();
          const contact = byHex.get(hex);
          if (!contact) {
            missing.push(hex);
            continue;
          }
          const { changed } = await this.applyContactFavorite(contact, u.favorite === true);
          if (changed) updated++;
        }
        return { ok: true, updated, missing };
      }

      case 'set_contact_name': {
        // Rename a contact in the device's saved contact table via
        // CMD_ADD_UPDATE_CONTACT (opcode 9), keeping every other field
        // (type, flags, out_path, advert time, coords) exactly as the device
        // holds it. Used by the Virtual Node's AddUpdateContact relay (#5350).
        // Local serial write, no RF.
        //
        // Same shape as set_out_path (#4631): the Ok/Err ack is tag-less and a
        // concurrent command's Err can cannibalise it, so serialize the
        // read-modify-write on the shared-ack lock, swallow a write rejection,
        // and let a read-back of the stored name decide the outcome.
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Set-contact-name target not found');
        const name = String(params.name ?? '');
        // Firmware ContactInfo.name is char[32] incl. the NUL terminator.
        if (Buffer.byteLength(name, 'utf8') > 31) throw new Error('set_contact_name: name longer than 31 bytes');
        const targetHex = bytesToHex(publicKey);
        const timeoutMs = Number(params.timeout_ms) || 15_000;
        const verified = await this.runExclusiveRadioOp(async () => this.withTimeout((async () => {
          const before = (await c.getContacts()) as RawDeviceContact[];
          const contact = before.find((ct) => bytesToHex(ct.publicKey) === targetHex);
          if (!contact) throw new Error('Set-contact-name target not in device contact list');
          try {
            await c.addOrUpdateContact(
              contact.publicKey,
              contact.type,
              typeof contact.flags === 'number' ? contact.flags : 0,
              contact.outPathLen,
              contact.outPath,
              name,
              contact.lastAdvert,
              contact.advLat,
              contact.advLon,
            );
          } catch (writeErr) {
            const detail = writeErr instanceof Error ? writeErr.message : writeErr == null ? 'no ack (uncorrelated Err)' : String(writeErr);
            logger.debug(`[MeshCore] set_contact_name write ack errored for ${targetHex} (${detail}); verifying via read-back`);
          }
          const after = (await c.getContacts()) as RawDeviceContact[];
          const updated = after.find((ct) => bytesToHex(ct.publicKey) === targetHex);
          return !!updated && updated.advName === name;
        })(), timeoutMs, 'set_contact_name'), 'set_contact_name');
        if (!verified) {
          throw new Error('set_contact_name not confirmed on device: read-back shows the name was not stored');
        }
        return { ok: true };
      }

      case 'send_message': {
        const to = params.to as string | null | undefined;
        const text = String(params.text ?? '');
        // Explicit attempt/senderTimestamp (#5202): MeshCoreManager passes these
        // for every send it makes through performScopedSend, so it controls
        // both fields itself instead of letting meshcore.js's sendTextMessage()/
        // sendChannelTextMessage() wrappers mint a fresh timestamp (and, for
        // DMs, hardcode attempt=0) on every call — including a *retry* of an
        // already-sent message, which is what produced duplicate deliveries.
        // A caller that doesn't need retry control (sendRoomPost) can omit
        // sender_timestamp and fall back to the library wrappers below.
        const attempt = params.attempt !== undefined ? Number(params.attempt) : undefined;
        const senderTimestamp = params.sender_timestamp !== undefined ? Number(params.sender_timestamp) : undefined;
        if (to) {
          // Direct message: locate the full contact pubkey (DM API needs the
          // full 32-byte public key, not the 6-byte prefix the manager passes).
          const fullKey = await this.resolvePublicKey(to);
          if (!fullKey) {
            throw new Error(`Contact not found for public key ${to.substring(0, 12)}…`);
          }
          const sentResp = senderTimestamp !== undefined
            ? await this.sendTextMessageWithAttempt(c, K, fullKey, text, attempt ?? 0, senderTimestamp)
            : await c.sendTextMessage(fullKey, text);
          return {
            sent: true,
            expectedAckCrc: sentResp?.expectedAckCrc ?? null,
            estTimeout: sentResp?.estTimeout ?? null,
          };
        }
        // No recipient → broadcast on a channel. `channel_idx` is optional;
        // historical callers omit it and get channel 0, which the firmware's
        // primary "Public" slot is conventionally bound to. Multi-channel
        // callers (Phase 2 of the channels feature) pass a specific idx.
        const channelIdxRaw = params.channel_idx;
        const channelIdx =
          channelIdxRaw === undefined || channelIdxRaw === null
            ? 0
            : Number(channelIdxRaw);
        if (!Number.isInteger(channelIdx) || channelIdx < 0 || channelIdx > 255) {
          throw new Error(`Invalid channel index: ${channelIdxRaw}`);
        }
        if (senderTimestamp !== undefined) {
          await this.sendChannelTextMessageWithTimestamp(c, K, channelIdx, text, senderTimestamp);
        } else {
          await c.sendChannelTextMessage(channelIdx, text);
        }
        return { sent: true };
      }

      case 'set_flood_scope': {
        // MeshCore region/scope (#3667). The device holds a single global flood
        // scope (CMD_SET_FLOOD_SCOPE=54); the manager asserts it before each
        // send. Three distinct intents (#4932):
        //   • unscoped:true  → force truly-unscoped (public flood, no region),
        //     OVERRIDING the node's persistent default region. This needs the
        //     v12+ sub-command [54][0x01] (send_unscoped=true); the empty-key
        //     form below does NOT do this — firmware treats an empty key as
        //     "revert to the persistent default region", which is exactly the
        //     bug this fixes.
        //   • region non-empty → a named region (transport key = first 16 bytes
        //     of sha256("#region")).
        //   • else → clear the transient override (revert to the node default).
        if (params.unscoped === true) {
          if (this.cachedFirmwareVer != null && this.cachedFirmwareVer >= 12) {
            // meshcore.js only exposes the [54][0x00][key] form
            // (setFloodScope/clearFloodScope), so build the truly-unscoped
            // sub-command frame [54][0x01] (no key) by hand and await the same
            // Ok/Err the library does. Frame: [CMD_SET_FLOOD_SCOPE=54, 0x01].
            await new Promise<void>((resolve, reject) => {
              const onOk = () => {
                c.off(K.ResponseCodes.Ok, onOk);
                c.off(K.ResponseCodes.Err, onErr);
                resolve();
              };
              const onErr = () => {
                c.off(K.ResponseCodes.Ok, onOk);
                c.off(K.ResponseCodes.Err, onErr);
                reject(new Error('Device rejected unscoped flood-scope command'));
              };
              c.once(K.ResponseCodes.Ok, onOk);
              c.once(K.ResponseCodes.Err, onErr);
              c.sendToRadioFrame(Uint8Array.from([K.CommandCodes.SetFloodScope, 0x01]));
            });
            return { ok: true, scope: null, unscoped: true };
          }
          // Pre-v12 firmware has no transient unscoped command, and the only
          // alternative (rewriting the node's saved default region via CMD 63)
          // is destructive, so degrade to the node default and warn (#4932).
          logger.warn(
            `[MeshCoreNative:${this.sourceId}] Per-message unscoped flood is unsupported on companion protocol ` +
            `v${this.cachedFirmwareVer ?? '?'} (needs v12+); falling back to the node's default region.`,
          );
          await c.clearFloodScope();
          return { ok: true, scope: null, unscoped: false, degraded: true };
        }
        const regionRaw = params.region;
        const region = typeof regionRaw === 'string' ? regionRaw.trim() : '';
        if (!region) {
          await c.clearFloodScope();
          return { ok: true, scope: null };
        }
        const name = region.startsWith('#') ? region : `#${region}`;
        const transportKey = createHash('sha256').update(name, 'utf8').digest().subarray(0, 16);
        await c.setFloodScope(Uint8Array.from(transportKey));
        return { ok: true, scope: region };
      }

      case 'send_channel_data': {
        // CMD_SEND_CHANNEL_DATA (62), flood only (#6680): the MCOimg picture
        // send. Built by hand like the other raw commands here, then await
        // the same Ok/Err the library wrappers do. The manager checks the
        // companion code (>= 11) before it picks this path.
        const channelIdx = Number(params.channel_idx);
        if (!Number.isInteger(channelIdx) || channelIdx < 0 || channelIdx > 255) {
          throw new Error(`Invalid channel index: ${params.channel_idx}`);
        }
        const dataType = Number(params.data_type);
        if (!Number.isInteger(dataType) || dataType <= 0 || dataType > 0xffff) {
          throw new Error(`Invalid data_type: ${params.data_type}`);
        }
        const payloadHex = typeof params.payload_hex === 'string' ? params.payload_hex : '';
        if (!/^(?:[0-9a-f]{2})+$/i.test(payloadHex)) {
          throw new Error('send_channel_data needs a hex payload');
        }
        const payload = Uint8Array.from(Buffer.from(payloadHex, 'hex'));
        if (payload.length > MESHCORE_MAX_GROUP_DATA_LENGTH) {
          throw new Error(`Channel data payload is ${payload.length} bytes (max ${MESHCORE_MAX_GROUP_DATA_LENGTH})`);
        }
        await new Promise<void>((resolve, reject) => {
          const onOk = () => {
            c.off(K.ResponseCodes.Ok, onOk);
            c.off(K.ResponseCodes.Err, onErr);
            resolve();
          };
          const onErr = () => {
            c.off(K.ResponseCodes.Ok, onOk);
            c.off(K.ResponseCodes.Err, onErr);
            reject(new Error('Device rejected channel data send'));
          };
          c.once(K.ResponseCodes.Ok, onOk);
          c.once(K.ResponseCodes.Err, onErr);
          c.sendToRadioFrame(buildSendChannelDataFrame(channelIdx, dataType, payload));
        });
        return { sent: true };
      }

      case 'set_path_hash_mode': {
        // MeshCore default path hash size (#4945). Persistent device preference
        // (NodePrefs.path_hash_mode) set via CMD_SET_PATH_HASH_MODE=61; firmware
        // then stamps every outgoing flood with this width. Wire value is
        // size-1 (mode 0/1/2 → 1/2/3 bytes); mode 3 is rejected by firmware.
        // meshcore.js has no wrapper, so hand-build [61][0x00][mode] and await
        // Ok/Err. The reserved second byte MUST be 0 or the firmware ignores it.
        const size = Number(params.size);
        if (![1, 2, 3].includes(size)) {
          throw new Error(`Invalid path hash size: ${params.size} (must be 1, 2, or 3)`);
        }
        const mode = size - 1;
        await new Promise<void>((resolve, reject) => {
          const onOk = () => {
            c.off(K.ResponseCodes.Ok, onOk);
            c.off(K.ResponseCodes.Err, onErr);
            resolve();
          };
          const onErr = () => {
            c.off(K.ResponseCodes.Ok, onOk);
            c.off(K.ResponseCodes.Err, onErr);
            reject(new Error('Device rejected set_path_hash_mode command'));
          };
          c.once(K.ResponseCodes.Ok, onOk);
          c.once(K.ResponseCodes.Err, onErr);
          c.sendToRadioFrame(Uint8Array.from([61, 0x00, mode]));
        });
        return { ok: true, size };
      }

      case 'send_advert': {
        // Reach is explicit: a missing or unknown mode is a caller bug, and
        // guessing would risk a flood nobody asked for.
        const mode = params.mode;
        if (mode !== 'zero_hop' && mode !== 'flood') {
          throw new Error(`send_advert requires mode 'zero_hop' or 'flood' (got ${String(mode)})`);
        }
        await c.sendAdvert(mode === 'flood' ? K.SelfAdvertTypes.Flood : K.SelfAdvertTypes.ZeroHop);
        return { sent: true, mode };
      }

      case 'send_cli': {
        // Remote-admin: send a CLI command to a distant node as an encrypted
        // DM with txtType=CliData. The remote runs it through its
        // CommonCLI::handleCommand() handler and replies as a normal contact
        // message — also tagged with txtType=CliData — which we route to
        // 'cli_reply' in the ContactMsgRecv handler above. The send path
        // itself only resolves on the firmware's 'Sent' push; the reply is
        // delivered asynchronously and correlated by the manager.
        const to = params.public_key as string | null | undefined;
        const text = String(params.text ?? '');
        if (!to) {
          throw new Error('send_cli requires public_key');
        }
        if (text.length === 0) {
          throw new Error('send_cli requires non-empty text');
        }
        const fullKey = await this.resolvePublicKey(to);
        if (!fullKey) {
          throw new Error(`Contact not found for public key ${to.substring(0, 12)}…`);
        }
        // The firmware addresses the CLI text from its own contact table; a
        // target it doesn't hold fails instantly with no RF (#5349).
        await this.requireDeviceContact(c, fullKey);
        // A Companion target (fw 1.18.0+, #5867) runs only TXT_TYPE_CLI_COMMAND
        // (3); CliData (1) is what repeaters take and what every reply carries.
        const txtType = params.txt_type === 'command' ? TXT_TYPE_CLI_COMMAND : K.TxtTypes.CliData;
        await c.sendTextMessage(fullKey, text, txtType);
        return { sent: true };
      }

      case 'set_contact_remote_cli': {
        // Set/clear ContactInfo.flags bit 4 (mask 0x10, fw 1.18.0+, #5867):
        // when set, the companion runs TXT_TYPE_CLI_COMMAND lines from this
        // contact and replies over the air. Same read-modify-write as the
        // favourite bit, then a read-back. Local serial write, no RF.
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Remote-CLI target not found');
        const allowed = params.allowed === true;
        const targetHex = bytesToHex(publicKey);
        const contacts = (await c.getContacts()) as RawDeviceContact[];
        const contact = contacts.find((ct) => bytesToHex(ct.publicKey) === targetHex);
        if (!contact) throw new Error('Remote-CLI target not in device contact list');
        await this.applyContactFlag(contact, CONTACT_FLAG_REMOTE_CLI, allowed);
        const back = ((await c.getContacts()) as RawDeviceContact[])
          .find((ct) => bytesToHex(ct.publicKey) === targetHex);
        const flags = typeof back?.flags === 'number' ? back.flags : 0;
        if (((flags & CONTACT_FLAG_REMOTE_CLI) !== 0) !== allowed) {
          throw new Error('Remote-CLI permission not confirmed on device: read-back shows the old value');
        }
        return { ok: true, allowed, flags };
      }

      case 'login': {
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Login target not found');
        // CMD_SEND_LOGIN resolves the target against the companion's own
        // contact table; one it doesn't hold is answered at once with
        // ERR_CODE_NOT_FOUND and nothing goes out over the air. Check first so
        // the caller gets a clear reason instead of a bare "login failed"
        // (#5349). Local serial read only — no airtime.
        await this.requireDeviceContact(c, publicKey);
        // meshcore.js resolves login() with the parsed LoginSuccess push. On
        // firmware >= 1.16 that carries the remote's is_admin flag and firmware
        // version level, which the Virtual Node must relay so the app grants
        // admin access and unlocks version-gated features (neighbours / owner
        // info). Legacy firmware omits the trailing fields (undefined here).
        //
        // A REFUSED login is raced in alongside it. meshcore.js only listens
        // for LoginSuccess (0x85) — its constants mark LoginFail (0x86) "not
        // usable yet" — so on a wrong password its login() just sits there
        // until the timeout, and the caller cannot tell "the server said no"
        // from "the reply was lost on a lossy link". The firmware does send
        // 0x86 (examples/companion_radio/MyMesh.cpp, onContactResponse), so we
        // read it off the raw frame stream the same way the 0x8D and 0x8E
        // handlers above do, and surface it as a distinct error the scheduler
        // can act on immediately instead of retrying a password that will
        // never be accepted.
        //
        // We run the exchange ourselves instead of calling meshcore.js
        // `login()` (#5400): that waits only estTimeout + 1 s, which multi-hop
        // replies routinely miss, and its listeners cannot be detached from
        // outside, so neither a longer wait nor a cancel could be layered on
        // top without leaking them. See runLoginExchange().
        const login = await this.runLoginExchange(c, publicKey, String(params.password ?? ''), {
          signal: params.signal instanceof AbortSignal ? params.signal : undefined,
          onWait: typeof params.onWait === 'function' ? (params.onWait as (waitMs: number) => void) : undefined,
        });
        return {
          ok: true,
          is_admin: login?.isAdmin,
          server_timestamp: login?.serverTimestamp,
          acl_permissions: login?.aclPermissions,
          firmware_ver_level: login?.firmwareVerLevel,
        };
      }

      case 'get_status': {
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Status target not found');
        // Same contact-table lookup as login (#5349): fail clearly, no RF.
        await this.requireDeviceContact(c, publicKey);
        // Serialize + dedupe on this connection: the library's getStatus listens
        // on the shared, tag-less StatusResponse event with a `.once` handler, so
        // overlapping requests cannibalize each other's response and spam the
        // "ignoring..." log until they time out (#3815).
        const stats = await this.getStatusSerialized(c, publicKey);
        return {
          bat_mv: stats?.batt_milli_volts,
          up_secs: stats?.total_up_time_secs,
          queue_len: stats?.curr_tx_queue_len,
          noise_floor: stats?.noise_floor,
          last_rssi: stats?.last_rssi,
          // MeshCore reports SNR in quarter-dB units (raw register / 4 = true dB).
          // The vendored meshcore.js repeater status parser reads `last_snr` as a
          // raw int16 WITHOUT the /4 that every other SNR field in that file applies,
          // so scale it here to match the Companion app. RSSI is not quarter-dB
          // scaled, which is why `last_rssi` stays raw. (#3955)
          last_snr: typeof stats?.last_snr === 'number' ? stats.last_snr / 4 : undefined,
          packets_recv: stats?.n_packets_recv,
          packets_sent: stats?.n_packets_sent,
          air_time_secs: stats?.total_air_time_secs,
          sent_flood: stats?.n_sent_flood,
          sent_direct: stats?.n_sent_direct,
          recv_flood: stats?.n_recv_flood,
          recv_direct: stats?.n_recv_direct,
          errors: stats?.err_events,
          direct_dups: stats?.n_direct_dups,
          flood_dups: stats?.n_flood_dups,
          // RepeaterStats grew two trailing counters after the original 48-byte
          // layout: total_rx_air_time_secs (firmware v1.8) and n_recv_errors
          // (v1.12). meshcore.js only started decoding them in upstream PR #37
          // (#5125); both read back `null` from older firmware that stops the
          // payload short, so normalise that to `undefined` for the bridge shape.
          rx_air_time_secs: stats?.total_rx_air_time_secs ?? undefined,
          recv_errors: stats?.n_recv_errors ?? undefined,
          tx_power: undefined,
          radio_freq: undefined,
          radio_bw: undefined,
          radio_sf: undefined,
          radio_cr: undefined,
        };
      }

      case 'set_name':
        await c.setAdvertName(String(params.name ?? ''));
        // The cached self-info name is now stale; manager refreshes on its own.
        if (this.cachedSelfInfo) this.cachedSelfInfo.name = String(params.name ?? '');
        return { ok: true };

      case 'set_tx_power': {
        const power = Number(params.power);
        await c.setTxPower(power);
        if (this.cachedSelfInfo) {
          this.cachedSelfInfo.txPower = power;
        }
        return { ok: true };
      }

      case 'set_radio': {
        const freqMhz = Number(params.freq);
        const bwKhz = Number(params.bw);
        const sf = Number(params.sf);
        const cr = Number(params.cr);
        // Wire protocol expects integer-scaled units (kHz freq, Hz bw); the
        // library's BufferWriter.writeUInt32LE truncates floats and would
        // otherwise ship a wildly wrong frequency that the device rejects.
        await c.setRadioParams(mhzToLibFreq(freqMhz), khzToLibBw(bwKhz), sf, cr);
        if (this.cachedSelfInfo) {
          this.cachedSelfInfo.radioFreq = freqMhz;
          this.cachedSelfInfo.radioBw = bwKhz;
          this.cachedSelfInfo.radioSf = sf;
          this.cachedSelfInfo.radioCr = cr;
        }
        return { ok: true };
      }

      case 'set_coords': {
        const latFixed = Math.round(Number(params.lat) * 1e6);
        const lonFixed = Math.round(Number(params.lon) * 1e6);
        await c.setAdvertLatLong(latFixed, lonFixed);
        if (this.cachedSelfInfo) {
          this.cachedSelfInfo.advLat = latFixed;
          this.cachedSelfInfo.advLon = lonFixed;
        }
        return { ok: true };
      }

      case 'set_advert_loc_policy': {
        const policy = Number(params.policy);
        await c.setAdvertLocPolicy(policy);
        if (this.cachedSelfInfo) {
          (this.cachedSelfInfo as any).advLocPolicy = policy;
        }
        return { ok: true };
      }

      case 'set_telemetry_mode_base':
      case 'set_telemetry_mode_loc':
      case 'set_telemetry_mode_env': {
        const mode = telemetryModeStringToNumber(params.mode);
        if (cmd === 'set_telemetry_mode_base') {
          await c.setTelemetryModeBase(mode);
          if (this.cachedSelfInfo) (this.cachedSelfInfo as any).telemetryModeBase = mode;
        } else if (cmd === 'set_telemetry_mode_loc') {
          await c.setTelemetryModeLoc(mode);
          if (this.cachedSelfInfo) (this.cachedSelfInfo as any).telemetryModeLoc = mode;
        } else {
          await c.setTelemetryModeEnv(mode);
          if (this.cachedSelfInfo) (this.cachedSelfInfo as any).telemetryModeEnv = mode;
        }
        return { ok: true };
      }

      case 'set_other_params': {
        // Atomic multi-field SetOtherParams (issue #3904). telemetryMode* accept
        // the raw 2-bit values (numeric pass-through) as well as strings.
        // Only bit 0 of manual_add_contacts is the caller's: the per-type
        // auto-add bits above it are read from a fresh SelfInfo and kept
        // (P8a #6257, meshcore.js's setOtherParams used to wipe them).
        const manualBit = Number(params.manualAddContacts) ? 1 : 0;
        const telemetryModeBase = telemetryModeStringToNumber(params.telemetryModeBase ?? 0);
        const telemetryModeLoc = telemetryModeStringToNumber(params.telemetryModeLoc ?? 0);
        const telemetryModeEnv = telemetryModeStringToNumber(params.telemetryModeEnv ?? 0);
        const advLocPolicy = Number(params.advLocPolicy ?? 0) & 0xff;
        const info = (await c.getSelfInfo(10_000).catch(() => null)) as Record<string, unknown> | null;
        const cached = this.cachedSelfInfo as Record<string, unknown> | null;
        const rawManual = typeof info?.manualAddContacts === 'number'
          ? info.manualAddContacts
          : typeof cached?.manualAddContacts === 'number' ? cached.manualAddContacts : 0;
        const manualAddContacts = ((rawManual & 0xff) & ~0x01) | manualBit;
        const telemetryPacked = telemetryModeBase | (telemetryModeLoc << 2) | (telemetryModeEnv << 4);
        await this.writeOtherParamsFrame(c, K, {
          manual: manualAddContacts,
          telemPacked: telemetryPacked,
          advLoc: advLocPolicy,
        }, 'Device rejected the other-params setting');
        if (this.cachedSelfInfo) {
          const s = this.cachedSelfInfo as any;
          s.manualAddContacts = manualAddContacts;
          s.telemetryMode = telemetryPacked;
          s.telemetryModeBase = telemetryModeBase;
          s.telemetryModeLoc = telemetryModeLoc;
          s.telemetryModeEnv = telemetryModeEnv;
          s.advLocPolicy = advLocPolicy;
        }
        return { ok: true };
      }

      case 'set_other_params_raw': {
        // P16 #6285: restore of a device-config backup. Byte 1 goes out
        // VERBATIM (auto-add bits included), unlike set_other_params. The 5th
        // byte (multi_acks) is sent only when given (the caller limits it to
        // 0 or 1 on firmware >= 7) and is read back like set_multi_acks.
        // Local serial write, no RF.
        const manual = Number(params.manualAddContactsRaw);
        if (!Number.isInteger(manual) || manual < 0 || manual > 255) {
          throw new Error('Invalid manual_add_contacts byte');
        }
        const mode = (v: unknown): number => telemetryModeStringToNumber(v ?? 0);
        const base = mode(params.telemetryModeBase);
        const loc = mode(params.telemetryModeLoc);
        const env = mode(params.telemetryModeEnv);
        const advLoc = Number(params.advLocPolicy ?? 0) & 0xff;
        const telemPacked = base | (loc << 2) | (env << 4);
        let multiAcks: number | undefined;
        if (params.multiAcks !== undefined) {
          multiAcks = Number(params.multiAcks);
          if (!Number.isInteger(multiAcks) || multiAcks < 0 || multiAcks > 1) {
            throw new Error(`Invalid multi_acks value: ${params.multiAcks}`);
          }
        }
        await this.writeOtherParamsFrame(c, K, {
          manual, telemPacked, advLoc, ...(multiAcks !== undefined ? { multiAcks } : {}),
        }, 'Device rejected the restored settings');
        let readback: number | null = null;
        if (multiAcks !== undefined) {
          const back = (await c.getSelfInfo(10_000).catch(() => null)) as Record<string, unknown> | null;
          readback = typeof back?.multiAcks === 'number' ? back.multiAcks : null;
        }
        if (this.cachedSelfInfo) {
          const s: Record<string, unknown> = this.cachedSelfInfo;
          s.manualAddContacts = manual;
          s.telemetryMode = telemPacked;
          s.telemetryModeBase = base;
          s.telemetryModeLoc = loc;
          s.telemetryModeEnv = env;
          s.advLocPolicy = advLoc;
          if (readback !== null) s.multiAcks = readback;
        }
        return { ok: true, multi_acks: readback };
      }

      case 'set_auto_add_contacts': {
        // Toggle auto-add (#5502): bit 0 of NodePrefs.manual_add_contacts.
        // Firmware: isAutoAddEnabled() == (manual_add_contacts & 1) == 0. The
        // higher bits are per-type auto-add flags, and SetOtherParams(38)
        // rewrites the telemetry modes and advert location policy in the same
        // frame, so this is a read-modify-write against a FRESH SelfInfo.
        // Local serial write — nothing is transmitted.
        const enabled = params.enabled === true;
        const cur = await this.readOtherParams(c);
        const next = enabled ? cur.manual & ~0x01 : cur.manual | 0x01;
        await this.writeOtherParamsFrame(c, K, {
          manual: next,
          telemPacked: cur.telemPacked,
          advLoc: cur.advLoc,
        }, 'Device rejected the auto-add setting');
        if (this.cachedSelfInfo) {
          const s: Record<string, unknown> = this.cachedSelfInfo;
          s.manualAddContacts = next;
          s.telemetryMode = cur.telemPacked;
          s.telemetryModeBase = cur.telemPacked & 0b11;
          s.telemetryModeLoc = (cur.telemPacked >> 2) & 0b11;
          s.telemetryModeEnv = (cur.telemPacked >> 4) & 0b11;
          s.advLocPolicy = cur.advLoc;
        }
        return { manual_add_contacts: next, auto_add: (next & 0x01) === 0 };
      }

      case 'set_multi_acks': {
        // P8a #6257: 5th byte of SetOtherParams (companion-v1.7.4+). Older
        // firmware ignores it, so read SelfInfo back and report what the
        // device kept: the manager turns a mismatch into MULTI_ACKS_UNSUPPORTED.
        // Local serial write; the AIRTIME effect is why the route caps it at 1.
        const value = Number(params.value);
        if (!Number.isInteger(value) || value < 0 || value > 255) {
          throw new Error(`Invalid multi_acks value: ${params.value}`);
        }
        const cur = await this.readOtherParams(c);
        await this.writeOtherParamsFrame(c, K, {
          manual: cur.manual,
          telemPacked: cur.telemPacked,
          advLoc: cur.advLoc,
          multiAcks: value,
        }, 'Device rejected the multi-ACKs setting');
        const back = (await c.getSelfInfo(10_000).catch(() => null)) as Record<string, unknown> | null;
        const readback = typeof back?.multiAcks === 'number' ? back.multiAcks : null;
        if (this.cachedSelfInfo && readback !== null) {
          this.cachedSelfInfo.multiAcks = readback;
        }
        return { multi_acks: readback, requested: value };
      }

      case 'set_device_pin': {
        // P8a #6257: CMD_SET_DEVICE_PIN (37) [37][u32 LE pin]. No meshcore.js
        // helper. Firmware accepts 0 or 100000-999999 (else ERR); applies
        // after the next boot. Local serial write, no RF.
        const pin = Number(params.pin);
        if (!Number.isInteger(pin) || (pin !== 0 && (pin < 100000 || pin > 999999))) {
          throw new Error('BLE PIN must be 0 or 100000-999999');
        }
        const frame = new Uint8Array(5);
        frame[0] = 37;
        new DataView(frame.buffer).setUint32(1, pin, true);
        await this.rawOkErr(c, K, frame, 'Device rejected the BLE PIN');
        return { ok: true, pin };
      }

      case 'factory_reset': {
        // P8a #6257: CMD_FACTORY_RESET (51) [51]['r','e','s','e','t']. The
        // firmware disables serial BEFORE formatting, so the OK may never
        // arrive: resolve on OK, on disconnect, or after 3 s of silence.
        // ERR fails. Local only, but it wipes identity, prefs, channels,
        // contacts. The caller audits first.
        const frame = Uint8Array.from([51, 0x72, 0x65, 0x73, 0x65, 0x74]);
        const how = await new Promise<'ok' | 'disconnected' | 'silence'>((resolve, reject) => {
          const cleanup = () => {
            clearTimeout(timer);
            c.off(K.ResponseCodes.Ok, onOk);
            c.off(K.ResponseCodes.Err, onErr);
            this.off('disconnected', onDisc);
          };
          const onOk = () => { cleanup(); resolve('ok'); };
          const onErr = () => { cleanup(); reject(new Error('Device rejected the factory reset')); };
          const onDisc = () => { cleanup(); resolve('disconnected'); };
          const timer = setTimeout(() => { cleanup(); resolve('silence'); }, FACTORY_RESET_SILENCE_MS);
          c.once(K.ResponseCodes.Ok, onOk);
          c.once(K.ResponseCodes.Err, onErr);
          this.once('disconnected', onDisc);
          c.sendToRadioFrame(frame);
        });
        return { ok: true, how };
      }

      case 'get_autoadd_config': {
        // CMD_GET_AUTOADD_CONFIG (59) -> RESP_CODE_AUTOADD_CONFIG (25). Older
        // firmware answers Err or nothing: report `supported: false`.
        // Local serial read, no RF. Uses the shared radio-op lock because the
        // raw frame has no tag to match its reply against (the generic
        // runOtherParamsOp lock is not on this tree).
        const reply = await this.runExclusiveRadioOp(
          () => this.autoAddExchange(c, Uint8Array.from([59])),
          'get_autoadd_config',
        );
        return reply.kind === 'reply'
          ? this.autoAddToData(reply.config, reply.maxHops)
          : this.autoAddToData(null, 0);
      }

      case 'set_autoadd_config': {
        // CMD_SET_AUTOADD_CONFIG (58): [58][autoadd_config][autoadd_max_hops].
        // Read-modify-write inside ONE radio op: fetch the current bytes, apply
        // only the fields given, send both bytes, read back what the device
        // kept. Local serial write, no RF.
        const patch = params as {
          overwrite_oldest?: unknown;
          types?: Record<string, unknown>;
          max_hops?: unknown;
        };
        return await this.runExclusiveRadioOp(async () => {
          const cur = await this.autoAddExchange(c, Uint8Array.from([59]));
          if (cur.kind !== 'reply') return this.autoAddToData(null, 0);
          let config = cur.config;
          const setBit = (bit: number, v: unknown) => {
            if (typeof v === 'boolean') config = v ? config | bit : config & ~bit;
          };
          setBit(0x01, patch.overwrite_oldest);
          setBit(0x02, patch.types?.chat);
          setBit(0x04, patch.types?.repeater);
          setBit(0x08, patch.types?.room);
          setBit(0x10, patch.types?.sensor);
          let maxHops = cur.maxHops;
          if (patch.max_hops !== undefined && patch.max_hops !== null) {
            const n = Number(patch.max_hops);
            if (!Number.isInteger(n) || n < 0 || n > 64) {
              throw new Error('max_hops must be a whole number from 0 to 64');
            }
            maxHops = n;
          }
          const ack = await this.autoAddExchange(c, Uint8Array.from([58, config & 0xff, maxHops & 0xff]));
          if (ack.kind === 'err') throw new Error('Device rejected the auto-add options');
          if (ack.kind === 'timeout') throw new Error('Device did not answer the auto-add options');
          const back = await this.autoAddExchange(c, Uint8Array.from([59]));
          if (back.kind !== 'reply') throw new Error('Could not read back the auto-add options');
          return this.autoAddToData(back.config, back.maxHops);
        }, 'set_autoadd_config');
      }

      case 'run_cli': {
        // CMD_RUN_CLI_COMMAND (66) -> RESP_CODE_CLI_REPLY (29), companion
        // protocol v14+ (fw 1.18.0, #5866). The device runs the line through
        // its own text CLI and answers in the same frame exchange. Local serial
        // only: none of the companion's CLI verbs transmit. The reply carries
        // no tag, so it shares the radio-op lock like the auto-add frames.
        const text = String(params.command ?? '');
        const timeoutMs = Number(params.timeout_ms) > 0 ? Number(params.timeout_ms) : 5_000;
        const reply = await this.runExclusiveRadioOp(
          () => this.cliExchange(c, text, timeoutMs),
          'run_cli',
        );
        if (reply.kind === 'err') throw new Error('Device rejected the CLI command');
        if (reply.kind === 'timeout') throw new Error(`CLI command timed out after ${timeoutMs}ms`);
        return { reply: reply.text };
      }

      case 'send_raw_packet': {
        // CMD_SEND_RAW_PACKET (65), companion v13+ (fw 1.16, #6282). The caller
        // hands us a finished packet frame `[65][priority][raw packet]`; the
        // radio queues it as is (no route bits, no transport codes, not marked
        // seen). This puts energy on the air, so it is an RF command: it is in
        // RF_BRIDGE_COMMANDS and blocked in receive-only mode.
        if (this.cachedFirmwareVer == null || this.cachedFirmwareVer < MIN_RAW_PACKET_FW_VER) {
          throw new MeshCoreRawSendError(
            'FIRMWARE_UNSUPPORTED',
            `Raw packet send needs companion protocol v${MIN_RAW_PACKET_FW_VER}+ (device reports ` +
              `${this.cachedFirmwareVer == null ? 'unknown' : 'v' + this.cachedFirmwareVer})`,
          );
        }
        const hex = typeof params.frame_hex === 'string' ? params.frame_hex : '';
        const frame = /^([0-9a-f]{2})+$/i.test(hex) ? Uint8Array.from(Buffer.from(hex, 'hex')) : null;
        // 176 = firmware MAX_FRAME_SIZE; longer frames corrupt silently on serial.
        if (!frame || frame[0] !== 65 || frame.length < 4 || frame.length > 176) {
          throw new MeshCoreRawSendError('FRAME_INVALID', 'Invalid raw packet frame');
        }
        const res = await this.runExclusiveRadioOp(
          () => this.frameExchange(c, frame, (f) => (f[0] === K.ResponseCodes.Ok ? true : undefined), 5_000),
          'send_raw_packet',
        );
        if (res.kind === 'timeout') throw new MeshCoreRawSendError('TIMEOUT', 'Raw packet send timed out');
        if (res.kind === 'err') {
          if (res.code === 1) throw new MeshCoreRawSendError('FIRMWARE_UNSUPPORTED', 'Device does not support raw packet send');
          if (res.code === 3) throw new MeshCoreRawSendError('TABLE_FULL', 'Device send queue is full');
          if (res.code === 6) throw new MeshCoreRawSendError('ILLEGAL_ARG', 'Device rejected the raw packet');
          throw new MeshCoreRawSendError('RAW_SEND_FAILED', `Device rejected the raw packet (err ${res.code ?? '?'})`);
        }
        return { sent: true };
      }

      case 'get_default_flood_scope': {
        // CMD_GET_DEFAULT_FLOOD_SCOPE (64) -> RESP_CODE_DEFAULT_FLOOD_SCOPE (28):
        // `[28][name 31][key 16]`, or just `[28]` when the node has no default.
        // Local read, no RF. Needed to mirror `sendFloodScoped` on a raw send.
        if (this.cachedFirmwareVer != null && this.cachedFirmwareVer < 11) return { default: null };
        const res = await this.runExclusiveRadioOp(
          () => this.frameExchange(c, Uint8Array.from([64]), (f) => (f[0] === 28 ? f : undefined), 5_000),
          'get_default_flood_scope',
        );
        if (res.kind === 'timeout') throw new Error('get_default_flood_scope timed out');
        if (res.kind === 'err') return { default: null };
        const f = res.value;
        if (f.length < 1 + 31 + 16) return { default: null };
        const nameBytes = f.subarray(1, 32);
        const nul = nameBytes.indexOf(0);
        const name = Buffer.from(nameBytes.subarray(0, nul < 0 ? nameBytes.length : nul)).toString('utf8');
        const key = Buffer.from(f.subarray(32, 48)).toString('hex');
        return { default: { name, key_hex: key } };
      }

      case 'get_stats': {
        const type = String(params.type ?? 'core');
        const typeCode =
          type === 'radio'
            ? K.StatsTypes.Radio
            : type === 'packets'
              ? K.StatsTypes.Packets
              : K.StatsTypes.Core;
        const response = await c.getStats(typeCode);
        return this.statsResponseToBridgeShape(type, response?.data);
      }

      case 'get_device_time': {
        const response = await c.getDeviceTime();
        return { time: response?.epochSecs ?? null };
      }

      case 'device_query': {
        // SupportedCompanionProtocolVersion = 1
        // meshcore.js drops the trailing `client_repeat` (v9+, byte 80) and
        // `path_hash_mode` (v10+, byte 81) bytes into `manufacturerModel`, so
        // tap the raw DeviceInfo frame (RESP 13) for them (#6282).
        let rawInfo: Uint8Array | null = null;
        const tapInfo = (raw: Uint8Array | number[]) => {
          if (raw && raw.length >= 1 && raw[0] === 13) rawInfo = Uint8Array.from(raw);
        };
        c.on?.('rx', tapInfo);
        let info: Awaited<ReturnType<typeof c.deviceQuery>>;
        try {
          info = await c.deviceQuery(1);
        } finally {
          c.off?.('rx', tapInfo);
        }
        const rawFrame = rawInfo as Uint8Array | null;
        const fwv = typeof info?.firmwareVer === 'number' ? info.firmwareVer : 0;
        const repeat = rawFrame && fwv >= 9 && rawFrame.length > 80 ? rawFrame[80] !== 0 : undefined;
        const pathHashMode = rawFrame && fwv >= 10 && rawFrame.length > 81 ? rawFrame[81] : undefined;
        // The upstream meshcore.js library reads the entire remainder of the
        // DeviceInfo frame as `manufacturerModel`. Newer firmware packs the
        // hardware model name and a firmware-version string (e.g. "v1.7.0") as
        // separate NUL-terminated segments into that remainder, so without
        // splitting we'd show both fields concatenated with stray NUL bytes
        // (rendered as unprintable squares) in the Info panel's Model row.
        const rawManuf = (info?.manufacturerModel ?? '') as string;
        const manufParts = rawManuf.split('\u0000').filter((s) => s.length > 0);
        const model = manufParts[0] ?? '';
        const verString = manufParts[1];
        // DeviceInfo byte 2 is MAX_CONTACTS / 2 on protocol v3+ firmware
        // (companion_radio MyMesh.cpp); meshcore.js lumps it into `reserved`.
        const reserved = info?.reserved as Uint8Array | number[] | undefined;
        const maxContacts =
          typeof info?.firmwareVer === 'number' && info.firmwareVer >= 3 && reserved && reserved.length > 0
            ? Number(reserved[0]) * 2
            : undefined;
        // Byte 3 is MAX_GROUP_CHANNELS on the same v3+ firmware (#5379): the
        // channel reorder uses it to confirm it read the whole slot table.
        const maxChannels =
          typeof info?.firmwareVer === 'number' && info.firmwareVer >= 3 && reserved && reserved.length > 1
            ? Number(reserved[1])
            : undefined;
        return {
          'fw ver': info?.firmwareVer,
          fw_build: info?.firmware_build_date,
          model,
          ver: verString,
          max_contacts: maxContacts,
          max_channels: maxChannels,
          repeat,
          path_hash_mode: pathHashMode,
        };
      }

      case 'request_telemetry': {
        // TODO: wire to meshcore.js fork helper when available — for now do
        // the binary request manually and decode LPP locally.
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Telemetry target not found');
        const reqType = K.BinaryRequestTypes.GetTelemetryData;
        // Serialize the 0x8C reply window against other radio ops on this
        // connection — see runExclusiveRadioOp. The library's own
        // sendBinaryRequest tag-matches its reply, but our raw-frame regions
        // request can't, so the two must not overlap.
        const responseData: Uint8Array = await this.runExclusiveRadioOp(
          () => c.sendBinaryRequest(publicKey, [reqType]),
          'request_telemetry',
        );
        // Decode locally rather than with meshcore.js's CayenneLpp.parse(),
        // which stops at the first type it does not know (e.g. altitude) and
        // drops every sensor after it (#6389).
        const records = parseCayenneLpp(responseData);
        // `raw` is the undecoded Cayenne-LPP payload. The Virtual Node relays it
        // verbatim in a TelemetryResponse(0x8B) push so the connecting app can
        // decode it itself, without us round-tripping through `records` (#3904).
        return { records, raw: Array.from(responseData) };
      }

      case 'set_telemetry_push_tags': {
        // Local only, nothing is sent (#6695).
        this.telemetryPushTags.clear();
        for (const t of (params.tags as unknown[]) ?? []) {
          const n = Number(t);
          if (Number.isInteger(n) && n > 0) this.telemetryPushTags.add(n >>> 0);
        }
        return { ok: true, count: this.telemetryPushTags.size };
      }

      case 'telemetry_subscribe': {
        // REQ_TYPE_SUBSCRIBE (0x08) over SendBinaryReq (#6695). `request` is
        // the full body built by buildSubscribeRequest(); the reply is
        // expiry_secs u16 LE + 2 reserved + scope name.
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Subscribe target not found');
        const request = (params.request as unknown[]).map((b) => Number(b) & 0xff);
        const pushTag = Number(params.push_tag) >>> 0;
        // Register the tag first: the node's first push can follow its reply
        // within one 60 s sensor cycle.
        if (pushTag) this.telemetryPushTags.add(pushTag);
        const responseData: Uint8Array = await this.runExclusiveRadioOp(
          () => c.sendBinaryRequest(publicKey, request),
          'telemetry_subscribe',
        );
        return { reply: Array.from(responseData) };
      }

      case 'telemetry_unsubscribe': {
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Unsubscribe target not found');
        await this.runExclusiveRadioOp(
          () => c.sendBinaryRequest(publicKey, [0x09]),
          'telemetry_unsubscribe',
        );
        return { ok: true };
      }

      case 'get_channels': {
        const list: any[] = await c.getChannels();
        return list.map((ch) => ({
          channel_idx: ch.channelIdx,
          name: typeof ch.name === 'string' ? ch.name : String(ch.name ?? ''),
          secret_hex: ch.secret ? bytesToHex(ch.secret) : '',
        }));
      }

      case 'set_channel': {
        const idx = Number(params.idx);
        const name = String(params.name ?? '');
        const secretHex = String(params.secret_hex ?? '');
        if (!Number.isInteger(idx) || idx < 0 || idx > 255) {
          throw new Error(`Invalid channel index: ${idx}`);
        }
        const secret = Uint8Array.from(hexToBytes(secretHex));
        if (secret.length !== 16) {
          throw new Error(`Channel secret must be 16 bytes, got ${secret.length}`);
        }
        await c.setChannel(idx, name, secret);
        return { ok: true };
      }

      case 'delete_channel': {
        const idx = Number(params.idx);
        if (!Number.isInteger(idx) || idx < 0 || idx > 255) {
          throw new Error(`Invalid channel index: ${idx}`);
        }
        await c.deleteChannel(idx);
        return { ok: true };
      }

      case 'get_channel_table': {
        // Whole slot table for the on-device reorder (#5379), read under the
        // shared-ack lock. `getChannels()` enumerates GetChannel until the
        // firmware answers Err, and that Err is tag-less, so an unrelated
        // command's Err landing mid-scan truncates the list silently. Holding
        // the lock keeps our own ops off the channel; the manager still reads
        // twice and compares, which catches anything else.
        const list = (await this.runExclusiveRadioOp(
          () => this.withTimeout(c.getChannels(), Number(params.timeout_ms) || 20_000, 'get_channel_table'),
          'get_channel_table',
        )) as RawDeviceChannel[];
        return list.map((ch) => ({
          channel_idx: ch.channelIdx,
          name: typeof ch.name === 'string' ? ch.name : String(ch.name ?? ''),
          secret_hex: ch.secret ? bytesToHex(ch.secret) : '',
        }));
      }

      case 'set_channel_verified': {
        // One slot write for the on-device reorder (#5379): CMD_SET_CHANNEL,
        // then CMD_GET_CHANNEL on the same slot. The write resolves on the
        // tag-less global Ok/Err, which a concurrent command can steal (the
        // #4631 set_out_path failure), so the ack is not trusted either way:
        // the read-back is the ground truth. Runs under the shared-ack lock
        // so none of our own uncorrelated ops overlap the pair.
        const idx = Number(params.idx);
        if (!Number.isInteger(idx) || idx < 0 || idx > 255) {
          throw new Error(`Invalid channel index: ${idx}`);
        }
        const name = String(params.name ?? '');
        const secretHex = String(params.secret_hex ?? '').toLowerCase();
        const secret = Uint8Array.from(hexToBytes(secretHex));
        if (secret.length !== 16) {
          throw new Error(`Channel secret must be 16 bytes, got ${secret.length}`);
        }
        const timeoutMs = Number(params.timeout_ms) || 10_000;
        return await this.runExclusiveRadioOp(async () => this.withTimeout((async () => {
          let ackError: string | null = null;
          try {
            await c.setChannel(idx, name, secret);
          } catch (writeErr) {
            // meshcore.js rejects with no argument on Err (#5102).
            ackError = writeErr instanceof Error ? writeErr.message : writeErr == null ? 'Err ack' : String(writeErr);
          }
          const readBack = (await c.getChannel(idx)) as RawDeviceChannel | undefined;
          const readName = typeof readBack?.name === 'string' ? readBack.name : String(readBack?.name ?? '');
          const readSecret = readBack?.secret ? bytesToHex(readBack.secret).toLowerCase() : '';
          const readIdx = Number(readBack?.channelIdx);
          return {
            verified: readIdx === idx && readName === name && readSecret === secretHex,
            channel_idx: readIdx,
            name: readName,
            secret_hex: readSecret,
            ack_error: ackError,
          };
        })(), timeoutMs, 'set_channel_verified'), 'set_channel_verified');
      }

      case 'has_contact': {
        // Is this key in the companion's saved contact table? (#5349)
        // Local serial read — no airtime.
        const hex = String(params.public_key ?? '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('has_contact requires a 64-hex public_key');
        const contacts = (await c.getContacts()) as RawDeviceContact[];
        return {
          on_device: contacts.some((ct) => bytesToHex(ct.publicKey) === hex),
          count: contacts.length,
        };
      }

      case 'add_contact': {
        // Explicit "Add to radio" (#5349). The manager owns the policy (full
        // table confirmation, favourite protection); this is the device IO.
        const hex = String(params.public_key ?? '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('add_contact requires a 64-hex public_key');
        const type = Number(params.adv_type);
        // Refuse ADV_TYPE_NONE (0): the firmware's transient-slot eviction
        // for it ignores favourites.
        if (!Number.isInteger(type) || type < 1 || type > 4) {
          throw new Error('add_contact requires adv_type 1-4');
        }
        const before = (await c.getContacts()) as RawDeviceContact[];
        if (before.some((ct) => bytesToHex(ct.publicKey) === hex)) {
          return { added: false, already: true, count: before.length, evicted: [] };
        }
        const errCode = this.captureErrCode(c);
        let ackFailed = false;
        try {
          await this.addNewDeviceContact(c, {
            publicKey: Uint8Array.from(hexToBytes(hex)),
            type,
            name: typeof params.name === 'string' ? params.name.slice(0, 31) : '',
            favorite: params.favorite === true,
            latitude: typeof params.latitude === 'number' ? params.latitude : null,
            longitude: typeof params.longitude === 'number' ? params.longitude : null,
          });
        } catch (err) {
          if (errCode.get() === MESHCORE_ERR_CODE_TABLE_FULL) throw new Error(MESHCORE_DEVICE_TABLE_FULL, { cause: err });
          // meshcore.js's Ok/Err ack is uncorrelated — a foreign Err can
          // reject this with no argument. The read-back below is authoritative.
          ackFailed = true;
          logger.debug(`[MeshCore:native] add_contact ack error (verifying by read-back): ${String(err)}`);
        } finally {
          errCode.stop();
        }
        const after = (await c.getContacts()) as RawDeviceContact[];
        const afterHex = new Set(after.map((ct) => bytesToHex(ct.publicKey)));
        if (!afterHex.has(hex)) {
          throw new Error(ackFailed ? 'The radio refused to store the contact' : 'The radio did not store the contact');
        }
        const evicted = before
          .map((ct) => bytesToHex(ct.publicKey))
          .filter((k) => !afterHex.has(k));
        return { added: true, already: false, count: after.length, evicted };
      }

      case 'add_contacts': {
        // Bulk "Push to radio" (#5502). Same device write as add_contact, but
        // the contact table is read ONCE before and ONCE after the batch
        // instead of twice per contact: a full read is ~150 bytes per contact
        // over serial, so per-contact reads made a large push quadratic.
        // The manager owns the policy (which contacts, how many fit). This
        // stops at the first ERR_CODE_TABLE_FULL. Local serial write — no RF.
        const list = Array.isArray(params.contacts) ? (params.contacts as Array<Record<string, unknown>>) : [];
        const items = list.map((p) => {
          const hex = String(p.public_key ?? '').toLowerCase();
          if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('add_contacts requires 64-hex public keys');
          const type = Number(p.adv_type);
          if (!Number.isInteger(type) || type < 1 || type > 4) {
            throw new Error('add_contacts requires adv_type 1-4');
          }
          return { hex, type, p };
        });
        const before = (await c.getContacts()) as RawDeviceContact[];
        const beforeHex = new Set(before.map((ct) => bytesToHex(ct.publicKey)));
        type AddStatus = 'added' | 'already' | 'failed' | 'table_full' | 'not_attempted';
        const results: Array<{ public_key: string; status: AddStatus }> = [];
        let full = false;
        for (const { hex, type, p } of items) {
          if (full) {
            results.push({ public_key: hex, status: 'not_attempted' });
            continue;
          }
          if (beforeHex.has(hex)) {
            results.push({ public_key: hex, status: 'already' });
            continue;
          }
          const errCode = this.captureErrCode(c);
          let tableFull = false;
          try {
            await this.addNewDeviceContact(c, {
              publicKey: Uint8Array.from(hexToBytes(hex)),
              type,
              name: typeof p.name === 'string' ? p.name.slice(0, 31) : '',
              favorite: p.favorite === true,
              latitude: typeof p.latitude === 'number' ? p.latitude : null,
              longitude: typeof p.longitude === 'number' ? p.longitude : null,
            });
          } catch (err) {
            if (errCode.get() === MESHCORE_ERR_CODE_TABLE_FULL) {
              tableFull = true;
            } else {
              // Uncorrelated ack (see add_contact): the read-back decides.
              logger.debug(`[MeshCore:native] add_contacts ack error for ${hex.substring(0, 12)}… (verifying by read-back): ${String(err)}`);
            }
          } finally {
            errCode.stop();
          }
          if (tableFull) {
            full = true;
            results.push({ public_key: hex, status: 'table_full' });
          } else {
            results.push({ public_key: hex, status: 'added' });
          }
        }
        const after = (await c.getContacts()) as RawDeviceContact[];
        const afterHex = new Set(after.map((ct) => bytesToHex(ct.publicKey)));
        for (const r of results) {
          if (r.status === 'added' && !afterHex.has(r.public_key)) r.status = 'failed';
        }
        const evicted = [...beforeHex].filter((k) => !afterHex.has(k));
        return { results, count: after.length, evicted };
      }

      case 'reset_contact_sync': {
        // "Clear stored posts & re-sync" (#6579). The room-post cursor is the
        // companion's ContactInfo.sync_since, which CMD_ADD_UPDATE_CONTACT on
        // an EXISTING contact leaves alone (companion_radio/MyMesh.cpp
        // updateContactFromFrame never writes it, and the add frame has no
        // field for it). Only a NEW contact starts at sync_since = 0, so the
        // contact is removed (CMD_REMOVE_CONTACT) and written back with every
        // field it had: type, flags, out path, name, advert time, position.
        // The shared secret is recomputed lazily from the key on first use.
        //
        // Both writes resolve on meshcore.js's uncorrelated Ok/Err ack (#4631),
        // so the whole sequence runs on the radio-op lock and every step is
        // confirmed by reading the table back. Local serial only, no RF.
        const hex = String(params.public_key ?? '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('reset_contact_sync requires a 64-hex public_key');
        const match = (ct: RawDeviceContact) => bytesToHex(ct.publicKey) === hex;
        const outcome = await this.runExclusiveRadioOp(async () => this.withTimeout((async () => {
          const before = (await c.getContacts()) as RawDeviceContact[];
          const contact = before.find(match);
          if (!contact) throw new Error(MESHCORE_CONTACT_NOT_ON_DEVICE);
          try {
            await c.removeContact(contact.publicKey);
          } catch (err) {
            logger.debug(`[MeshCore:native] reset_contact_sync remove ack error (verifying by read-back): ${String(err)}`);
          }
          const mid = (await c.getContacts()) as RawDeviceContact[];
          if (mid.some(match)) return { removed: false, readded: false };
          try {
            await c.addOrUpdateContact(
              contact.publicKey,
              contact.type,
              typeof contact.flags === 'number' ? contact.flags : 0,
              // meshcore.js reads out_path_len as Int8 (#5554); write the wire byte.
              contact.outPathLen & 0xff,
              contact.outPath,
              contact.advName,
              contact.lastAdvert,
              contact.advLat,
              contact.advLon,
            );
          } catch (err) {
            logger.debug(`[MeshCore:native] reset_contact_sync re-add ack error (verifying by read-back): ${String(err)}`);
          }
          const after = (await c.getContacts()) as RawDeviceContact[];
          return { removed: true, readded: after.some(match) };
        })(), Number(params.timeout_ms) || 20_000, 'reset_contact_sync'), 'reset_contact_sync');
        return outcome;
      }

      case 'remove_contact': {
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Remove-contact target not found');
        await c.removeContact(publicKey);
        return { ok: true };
      }

      case 'export_contact': {
        const publicKey = params.public_key
          ? await this.resolvePublicKey(params.public_key as string)
          : null;
        const response = await c.exportContact(publicKey ?? undefined);
        return {
          advert_bytes: response?.advertPacketBytes
            ? Array.from(response.advertPacketBytes as Uint8Array)
            : null,
        };
      }

      case 'import_contact': {
        const bytes = params.advert_bytes as number[] | Uint8Array;
        if (!bytes) throw new Error('import_contact requires advert_bytes');
        const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
        await c.importContact(arr);
        return { ok: true };
      }

      case 'set_device_time': {
        // meshcore.js's setDeviceTime()/syncDeviceTime() reject with NO argument
        // on an `Err` response, which surfaces upstream as the literal string
        // "undefined" (issue #3570). Drive the command ourselves with the same
        // descriptive Ok/Err idiom used by discover_nodes so a device rejection
        // produces an actionable error instead of `undefined`.
        const epoch = (params.epoch as number | undefined) ?? Math.floor(Date.now() / 1000);
        logger.debug(`[MeshCoreNative:${this.sourceId}] set_device_time → epoch=${epoch}`);
        // Resolution depends on the radio emitting Ok or Err. A synchronous
        // send failure propagates via `.catch(reject)`; if the firmware never
        // answers at all, runExclusiveRadioOp's own backstop timeout releases
        // the chain (sendCommand()'s outer `withTimeout` only rejects the
        // caller — it does not advance the chain by itself, #5243). Same
        // structure as discover_nodes / discover_path — serialize the Ok/Err
        // command-ack window against other radio ops on this connection (see
        // runExclusiveRadioOp) so a concurrent command's Err can't false-reject.
        await this.runExclusiveRadioOp(() => new Promise<void>((resolve, reject) => {
          const onOk = () => {
            c.off(this.constants!.ResponseCodes.Ok, onOk);
            c.off(this.constants!.ResponseCodes.Err, onErr);
            resolve();
          };
          const onErr = () => {
            c.off(this.constants!.ResponseCodes.Ok, onOk);
            c.off(this.constants!.ResponseCodes.Err, onErr);
            reject(new Error('device returned Err to set_device_time (firmware may not support setting the RTC over this transport)'));
          };
          c.once(this.constants!.ResponseCodes.Ok, onOk);
          c.once(this.constants!.ResponseCodes.Err, onErr);
          c.sendCommandSetDeviceTime(epoch).catch(reject);
        }), 'set_device_time');
        return { ok: true };
      }

      case 'get_neighbours': {
        const publicKey = await this.resolvePublicKey(params.public_key as string);
        if (!publicKey) throw new Error('Neighbours target not found');
        const count = typeof params.count === 'number' ? params.count : 10;
        const offset = typeof params.offset === 'number' ? params.offset : 0;
        const orderBy = typeof params.order_by === 'number' ? params.order_by : 0;
        const result = await c.getNeighbours(publicKey, count, offset, orderBy, 8);
        return {
          total: result.totalNeighboursCount,
          neighbours: (result.neighbours ?? []).map((n: any) => ({
            public_key_prefix: bytesToHex(n.publicKeyPrefix),
            heard_seconds_ago: n.heardSecondsAgo,
            snr: n.snr,
          })),
        };
      }

      case 'reboot':
        await c.sendCommandReboot();
        return { ok: true };

      case 'export_private_key': {
        const response = await c.exportPrivateKey();
        return {
          private_key: response?.privateKey
            ? bytesToHex(response.privateKey as Uint8Array)
            : null,
        };
      }

      case 'import_private_key': {
        const hexKey = params.private_key as string;
        if (!hexKey || hexKey.length !== 128) throw new Error('import_private_key requires a 128-char hex private key');
        const keyBytes = Uint8Array.from(hexToBytes(hexKey));
        await c.importPrivateKey(keyBytes);
        return { ok: true };
      }

      case 'shutdown':
        await this.disconnect();
        return { ok: true };

      case 'ping':
        return { pong: true };

      default:
        throw new Error(`Unknown native command: ${cmd}`);
    }
  }

  /** Fresh SelfInfo -> the raw SetOtherParams fields (P8a #6257). */
  private async readOtherParams(c: AnyConnection): Promise<{ manual: number; telemPacked: number; advLoc: number }> {
    const info = (await c.getSelfInfo(10_000)) as Record<string, unknown> | null;
    if (!info || typeof info.manualAddContacts !== 'number') {
      throw new Error('Could not read the current device settings');
    }
    const bits2 = (v: unknown): number => (typeof v === 'number' ? v : 0) & 0b11;
    const telemPacked = typeof info.telemetryMode === 'number'
      ? info.telemetryMode & 0xff
      : bits2(info.telemetryModeBase) | (bits2(info.telemetryModeLoc) << 2) | (bits2(info.telemetryModeEnv) << 4);
    return {
      manual: info.manualAddContacts & 0xff,
      telemPacked,
      advLoc: Number(info.advLocPolicy ?? 0) & 0xff,
    };
  }

  /** Send a raw frame and wait for the generic Ok / Err response. */
  private rawOkErr(c: AnyConnection, K: MeshCoreJsModule['Constants'], frame: Uint8Array, errMsg: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onOk = () => {
        c.off(K.ResponseCodes.Ok, onOk);
        c.off(K.ResponseCodes.Err, onErr);
        resolve();
      };
      const onErr = () => {
        c.off(K.ResponseCodes.Ok, onOk);
        c.off(K.ResponseCodes.Err, onErr);
        reject(new Error(errMsg));
      };
      c.once(K.ResponseCodes.Ok, onOk);
      c.once(K.ResponseCodes.Err, onErr);
      c.sendToRadioFrame(frame);
    });
  }

  /**
   * The one writer of CMD_SET_OTHER_PARAMS (38):
   * `[38][manual_add_contacts raw byte][telemetry packed][advert loc policy][multi_acks?]`.
   * `manual` is the RAW byte (auto-add bits kept). Without `multiAcks` the
   * frame is 4 bytes and the firmware leaves multi_acks untouched. Callers
   * run inside runOtherParamsOp (a read-modify-write needs it).
   */
  private writeOtherParamsFrame(
    c: AnyConnection,
    K: MeshCoreJsModule['Constants'],
    f: { manual: number; telemPacked: number; advLoc: number; multiAcks?: number },
    errMsg: string,
  ): Promise<void> {
    const bytes = [38, f.manual & 0xff, f.telemPacked & 0xff, f.advLoc & 0xff];
    if (f.multiAcks !== undefined) bytes.push(f.multiAcks & 0xff);
    return this.rawOkErr(c, K, Uint8Array.from(bytes), errMsg);
  }

  // ---------------- selfInfo / contact helpers ----------------

  private selfInfoToBridgeShape(): Record<string, unknown> | null {
    const info = this.cachedSelfInfo;
    if (!info) return null;
    return {
      public_key: bytesToHex(info.publicKey),
      name: info.name,
      adv_type: info.type,
      tx_power: info.txPower,
      max_tx_power: info.maxTxPower,
      radio_freq: info.radioFreq,
      radio_bw: info.radioBw,
      radio_sf: info.radioSf,
      radio_cr: info.radioCr,
      latitude: fixedToDegrees(info.advLat),
      longitude: fixedToDegrees(info.advLon),
      adv_loc_policy: info.advLocPolicy,
      manual_add_contacts: (info as any).manualAddContacts,
      multi_acks: info.multiAcks,
      telemetry_mode_base: (info as any).telemetryModeBase,
      telemetry_mode_loc: (info as any).telemetryModeLoc,
      telemetry_mode_env: (info as any).telemetryModeEnv,
    };
  }

  private statsResponseToBridgeShape(type: string, data: any): Record<string, unknown> {
    if (!data) return {};
    if (type === 'core') {
      return {
        battery_mv: data.batteryMilliVolts,
        uptime_secs: data.uptimeSecs,
        // `errors` sits between uptime and queue_len on the wire. meshcore.js
        // used to skip it, which made queue_len read the low byte of errors —
        // wrong on any device reporting non-zero errors (#5125).
        errors: data.errors ?? undefined,
        queue_len: data.queueLen ?? undefined,
      };
    }
    if (type === 'radio') {
      return {
        noise_floor: data.noiseFloor,
        last_rssi: data.lastRssi,
        last_snr: data.lastSnr,
        tx_air_secs: data.txAirSecs,
        rx_air_secs: data.rxAirSecs,
      };
    }
    if (type === 'packets') {
      return {
        recv: data.recv,
        sent: data.sent,
        flood_tx: data.nSentFlood,
        direct_tx: data.nSentDirect,
        flood_rx: data.nRecvFlood,
        direct_rx: data.nRecvDirect,
        recv_errors: data.nRecvErrors,
      };
    }
    return {};
  }

  /**
   * Resolve a hex public key (full 64-char or 12-char prefix) to the full
   * Uint8Array required by meshcore.js DM-shaped APIs. The manager passes
   * around hex strings, but meshcore.js wants raw bytes.
   */
  /**
   * Read-modify-write a contact's firmware favourite bit (ContactInfo.flags
   * bit 0), preserving the upper telemetry-permission bits. Re-sends the full
   * record via AddUpdateContact only when the bit actually changes. Shared by
   * the `set_contact_favorite` and `set_contacts_favorite` dispatch cases.
   */
  private applyContactFavorite(
    contact: RawDeviceContact,
    favorite: boolean,
  ): Promise<{ changed: boolean; flags: number }> {
    return this.applyContactFlag(contact, 0x01, favorite);
  }

  /** Set or clear one ContactInfo.flags bit, keeping the others. */
  private async applyContactFlag(
    contact: RawDeviceContact,
    mask: number,
    on: boolean,
  ): Promise<{ changed: boolean; flags: number }> {
    const currentFlags = typeof contact.flags === 'number' ? contact.flags : 0;
    const newFlags = (on ? (currentFlags | mask) : (currentFlags & ~mask)) & 0xff;
    const changed = newFlags !== currentFlags;
    if (changed && this.connection) {
      await this.connection.addOrUpdateContact(
        contact.publicKey,
        contact.type,
        newFlags,
        contact.outPathLen,
        contact.outPath,
        contact.advName,
        contact.lastAdvert,
        contact.advLat,
        contact.advLon,
      );
    }
    return { changed, flags: newFlags };
  }

  /**
   * One login attempt: send CMD_SEND_LOGIN and wait for the remote's answer
   * (#5400). Replaces meshcore.js `login()` so we own the wait and every
   * listener:
   *
   *  1. Send the login frame. Until the companion's local Sent ack arrives,
   *     an Err frame fails the attempt (ERR_CODE_NOT_FOUND → the contact left
   *     the table) and MESHCORE_LOGIN_SENT_ACK_TIMEOUT_MS bounds the wait.
   *  2. On Sent, wait max(estTimeout × 2, 10 s) for LoginSuccess (0x85)
   *     matching the target's 6-byte key prefix, and report that wait via
   *     `onWait` so the UI can count it down. Like meshcore.js, Err is no
   *     longer ours to read once Sent has arrived.
   *  3. A LoginFail (0x86) for the same prefix rejects at once with
   *     MESHCORE_LOGIN_REJECTED; `signal` aborting rejects with
   *     MESHCORE_LOGIN_CANCELLED.
   *
   * Every exit path — success, refusal, silence, Err, cancel, send failure —
   * runs the same cleanup, so no listener or timer outlives the attempt and a
   * reply that lands after a cancel or timeout is simply not heard.
   */
  private async runLoginExchange(
    c: AnyConnection,
    publicKey: Uint8Array,
    password: string,
    opts: { signal?: AbortSignal; onWait?: (waitMs: number) => void } = {},
  ): Promise<LoginSuccessFields> {
    const { signal, onWait } = opts;
    if (signal?.aborted) throw new Error(MESHCORE_LOGIN_CANCELLED);

    const ResponseCodes = this.constants?.ResponseCodes ?? {};
    const PushCodes = this.constants?.PushCodes ?? {};
    const expectedPrefix = bytesToHex(publicKey.slice(0, 6));

    const rejected = this.awaitLoginRejection(publicKey);
    // Registered BEFORE our own Err handler, so the code is recorded by the
    // time that handler runs (meshcore.js fires listeners in order).
    const errCode = this.captureErrCode(c);

    let timer: ReturnType<typeof setTimeout> | null = null;
    let onSent: ((resp: { estTimeout?: number }) => void) | null = null;
    let onSuccess: ((resp: { pubKeyPrefix?: Uint8Array }) => void) | null = null;
    let onErr: (() => void) | null = null;
    let onAbort: (() => void) | null = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (onSent) c.off(ResponseCodes.Sent, onSent);
      if (onSuccess) c.off(PushCodes.LoginSuccess, onSuccess);
      if (onErr) c.off(ResponseCodes.Err, onErr);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      onSent = onSuccess = onErr = onAbort = null;
      rejected.cancel();
      errCode.stop();
    };

    const exchange = new Promise<LoginSuccessFields>((resolve, reject) => {
      let sentSeen = false;
      onErr = () => {
        reject(errCode.get() === MESHCORE_ERR_CODE_NOT_FOUND
          ? new Error(MESHCORE_CONTACT_NOT_ON_DEVICE)
          : new Error(`Login failed (firmware error ${errCode.get() ?? 'unknown'})`));
      };
      onSent = (resp) => {
        if (sentSeen) return;
        sentSeen = true;
        if (onErr) c.off(ResponseCodes.Err, onErr);
        onErr = null;
        const waitMs = meshcoreLoginReplyWaitMs(resp?.estTimeout);
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => reject(new Error('Login timed out: no reply')), waitMs);
        try {
          onWait?.(waitMs);
        } catch (err) {
          logger.debug(`[MeshCoreNative:${this.sourceId}] login onWait callback threw: ${(err as Error).message}`);
        }
      };
      onSuccess = (resp) => {
        const prefix = resp?.pubKeyPrefix;
        if (!prefix || bytesToHex(Uint8Array.from(prefix)) !== expectedPrefix) return;
        resolve(resp as LoginSuccessFields);
      };
      onAbort = () => reject(new Error(MESHCORE_LOGIN_CANCELLED));

      c.on(ResponseCodes.Err, onErr);
      c.on(ResponseCodes.Sent, onSent);
      c.on(PushCodes.LoginSuccess, onSuccess);
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(
        () => reject(new Error('Login timed out: no Sent ack from the radio')),
        MESHCORE_LOGIN_SENT_ACK_TIMEOUT_MS,
      );
      Promise.resolve(c.sendCommandSendLogin(publicKey, password)).catch((err: unknown) => {
        reject(err instanceof Error ? err : new Error(String(err ?? 'Login send failed')));
      });
    });

    try {
      return await Promise.race([exchange, rejected.promise]);
    } finally {
      cleanup();
    }
  }

  /**
   * Watch the raw frame stream for a LoginFail push (0x86) aimed at
   * `publicKey`, for as long as one login attempt is in flight.
   *
   * Frame layout, from examples/companion_radio/MyMesh.cpp:
   *   [0x86] [reserved = 0] [pub_key_prefix 6B]
   * The prefix check matters because the push carries no request tag: two
   * overlapping logins to different contacts would otherwise cross wires.
   *
   * The returned promise only ever REJECTS (with MESHCORE_LOGIN_REJECTED) —
   * it is meant to lose the race whenever the login actually succeeds, so the
   * caller must always `cancel()` it to detach the listener. Two consequences
   * worth spelling out:
   *
   *  - With no connection it attaches nothing and never settles, leaving
   *    `Promise.race` to be decided entirely by `login()`. That is the correct
   *    degradation rather than a silent failure: `sendCommand`'s `login` case
   *    is only reached through `dispatch()`, which has already resolved a
   *    contact off the live connection, so a null here means the connection
   *    dropped mid-call and `login()` is about to reject on its own.
   *  - The `promise.catch(() => {})` below only swallows the rejection AFTER
   *    the race has read it. Without it, a refusal that the caller has already
   *    turned into a MESHCORE_LOGIN_REJECTED error would ALSO surface as an
   *    unhandled rejection and take the process down under
   *    `--unhandled-rejections=throw`. It hides nothing the caller did not see.
   */
  private awaitLoginRejection(publicKey: Uint8Array): {
    promise: Promise<never>;
    cancel: () => void;
  } {
    const PUSH_LOGIN_FAIL = 0x86;
    const expectedPrefix = bytesToHex(publicKey.slice(0, 6));
    const connection = this.connection;

    let onRx: ((frame: Uint8Array) => void) | null = null;
    const promise = new Promise<never>((_resolve, reject) => {
      if (!connection) {
        // Never settles — see the note above. login() decides the race.
        logger.debug('[MeshCore:native] No connection; skipping LoginFail watch');
        return;
      }
      onRx = (frame: Uint8Array) => {
        if (!frame || frame.length < 8 || frame[0] !== PUSH_LOGIN_FAIL) return;
        if (bytesToHex(frame.slice(2, 8)) !== expectedPrefix) return;
        logger.debug(
          `[MeshCore:native] Login refused by ${expectedPrefix}… (0x86 LoginFail)`,
        );
        reject(new Error(MESHCORE_LOGIN_REJECTED));
      };
      connection.on('rx', onRx);
    });

    // Attach the no-op handler AFTER the race has a reference, so a rejection
    // the caller already consumed cannot also count as unhandled.
    promise.catch(() => {});

    return {
      promise,
      cancel: () => {
        if (onRx && connection) connection.off('rx', onRx);
        onRx = null;
      },
    };
  }

  /**
   * Store a contact the companion does not hold yet, via CMD_ADD_UPDATE_CONTACT
   * (opcode 9). Local serial write — nothing goes on the air. Shared by the
   * discovery auto-add and the explicit "Add to radio" action (#5349).
   *
   * - Flood path (out_path_len 0xFF = OUT_PATH_UNKNOWN): the device learns the
   *   route from the next exchange.
   * - lastAdvert 0, so the node's next advert is not dropped by the firmware's
   *   replay guard (`timestamp <= last_advert_timestamp`, BaseChatMesh.cpp)
   *   and refreshes name/type/position.
   * - `favorite` sets flags bit 0, which the firmware's eviction honours.
   *
   * When the table is full, the firmware (BaseChatMesh::allocateContactSlot)
   * either overwrites the oldest NON-favourite contact (only if "overwrite
   * oldest" is enabled; it pushes 0x8F for the evicted one) or refuses with
   * ERR_CODE_TABLE_FULL. Never pass type 0 (ADV_TYPE_NONE): that takes the
   * firmware's transient-slot path, whose eviction does NOT check favourites.
   */
  private async addNewDeviceContact(
    connection: AnyConnection,
    opts: {
      publicKey: Uint8Array;
      type: number;
      name?: string;
      favorite?: boolean;
      latitude?: number | null;
      longitude?: number | null;
    },
  ): Promise<void> {
    const toFixed = (deg: number | null | undefined): number =>
      typeof deg === 'number' && Number.isFinite(deg) ? Math.round(deg * 1e6) : 0;
    await connection.addOrUpdateContact(
      opts.publicKey,
      opts.type,
      opts.favorite ? 0x01 : 0,
      0xff,
      new Uint8Array(64),
      opts.name ?? '',
      0,
      toFixed(opts.latitude),
      toFixed(opts.longitude),
    );
  }

  /**
   * Throw MESHCORE_CONTACT_NOT_ON_DEVICE unless `publicKey` is in the
   * companion's saved contact table (#5349). The firmware resolves login /
   * status / DM targets from that table only, so a missing contact would fail
   * instantly with a bare Err frame. Local serial read — no airtime.
   */
  private async requireDeviceContact(connection: AnyConnection, publicKey: Uint8Array): Promise<void> {
    const targetHex = bytesToHex(publicKey);
    const contacts = (await connection.getContacts()) as RawDeviceContact[];
    if (!contacts.some((ct) => bytesToHex(ct.publicKey) === targetHex)) {
      throw new Error(MESHCORE_CONTACT_NOT_ON_DEVICE);
    }
  }

  /**
   * Record the errCode of the next firmware Err frame (meshcore.js emits
   * `{ errCode }` on ResponseCodes.Err but its command wrappers reject with no
   * argument). The Err frame carries no request tag, so this is best-effort
   * attribution for the command in flight. Always call `stop()`.
   */
  private captureErrCode(connection: AnyConnection): { get: () => number | null; stop: () => void } {
    let code: number | null = null;
    const errEvent = this.constants?.ResponseCodes?.Err;
    const onErr = (resp: { errCode?: number | null } | undefined) => {
      if (code === null && typeof resp?.errCode === 'number') code = resp.errCode;
    };
    if (errEvent !== undefined) connection.on(errEvent, onErr);
    return {
      get: () => code,
      stop: () => {
        if (errEvent !== undefined) connection.off(errEvent, onErr);
      },
    };
  }

  private async resolvePublicKey(hexKey: string): Promise<Uint8Array | null> {
    if (!hexKey || !this.connection) return null;
    const normalized = hexKey.toLowerCase();
    // Already full key in hex?
    if (normalized.length === 64) {
      return Uint8Array.from(hexToBytes(normalized));
    }
    // Look up by prefix from the contact list. Require a UNIQUE match
    // (#5349): picking the first of several contacts sharing the prefix
    // would address the command to the wrong node.
    const contacts: any[] = await this.connection.getContacts();
    const matches = contacts.filter((ct) => bytesToHex(ct.publicKey).startsWith(normalized));
    if (matches.length !== 1) return null;
    const pk = matches[0].publicKey;
    return pk instanceof Uint8Array ? pk : Uint8Array.from(pk);
  }

  /**
   * DM send with an explicit `attempt`/`senderTimestamp`, bypassing meshcore.js's
   * `sendTextMessage()` wrapper (#5202). That wrapper always hardcodes
   * `attempt = 0` and stamps `Math.floor(Date.now() / 1000)` on every call —
   * correct for a genuinely new message, but wrong for a *retry* of one already
   * sent: other MeshCore clients (and the firmware's own retry cadence) expect a
   * retry to carry the SAME `senderTimestamp` with an incrementing `attempt`, so
   * the recipient recognizes it as the same logical send. Reusing the library's
   * fresh-timestamp wrapper for a retry instead made every retransmit look like a
   * brand new message, which is what produced duplicate deliveries.
   *
   * The underlying `sendCommandSendTxtMsg(txtType, attempt, senderTimestamp,
   * pubKeyPrefix, text)` already accepts both fields — it's just fire-and-forget
   * (no response correlation) — so this replicates the wrapper's own
   * Sent/Err `.once()` dance around it to still surface the firmware's
   * `expectedAckCrc`/`estTimeout`.
   */
  private sendTextMessageWithAttempt(
    c: AnyConnection,
    K: MeshCoreJsModule['Constants'],
    pubKey: Uint8Array,
    text: string,
    attempt: number,
    senderTimestamp: number,
  ): Promise<{ expectedAckCrc?: number; estTimeout?: number } | undefined> {
    return new Promise((resolve, reject) => {
      const onSent = (response: any) => {
        c.off(K.ResponseCodes.Sent, onSent);
        c.off(K.ResponseCodes.Err, onErr);
        resolve(response);
      };
      const onErr = () => {
        c.off(K.ResponseCodes.Sent, onSent);
        c.off(K.ResponseCodes.Err, onErr);
        reject(new Error('Device rejected DM send'));
      };
      c.once(K.ResponseCodes.Sent, onSent);
      c.once(K.ResponseCodes.Err, onErr);
      Promise.resolve(c.sendCommandSendTxtMsg(K.TxtTypes.Plain, attempt, senderTimestamp, pubKey, text)).catch(
        (err: unknown) => {
          c.off(K.ResponseCodes.Sent, onSent);
          c.off(K.ResponseCodes.Err, onErr);
          reject(err);
        },
      );
    });
  }

  /**
   * Channel send with an explicit `senderTimestamp` (#5202) — the channel retry
   * counterpart of {@link sendTextMessageWithAttempt}. The channel frame carries
   * no `attempt` field, so reusing the ORIGINAL timestamp on a retry produces a
   * byte-identical payload, which is what lets normal mesh dedup treat the
   * resend as the same message instead of a new one.
   */
  private sendChannelTextMessageWithTimestamp(
    c: AnyConnection,
    K: MeshCoreJsModule['Constants'],
    channelIdx: number,
    text: string,
    senderTimestamp: number,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const onOk = () => {
        c.off(K.ResponseCodes.Ok, onOk);
        c.off(K.ResponseCodes.Err, onErr);
        resolve();
      };
      const onErr = () => {
        c.off(K.ResponseCodes.Ok, onOk);
        c.off(K.ResponseCodes.Err, onErr);
        reject(new Error('Device rejected channel send'));
      };
      c.once(K.ResponseCodes.Ok, onOk);
      c.once(K.ResponseCodes.Err, onErr);
      Promise.resolve(c.sendCommandSendChannelTxtMsg(K.TxtTypes.Plain, channelIdx, senderTimestamp, text)).catch(
        (err: unknown) => {
          c.off(K.ResponseCodes.Ok, onOk);
          c.off(K.ResponseCodes.Err, onErr);
          reject(err);
        },
      );
    });
  }
}

function hexToBytes(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    out.push(parseInt(hex.substring(i, i + 2), 16));
  }
  return out;
}
