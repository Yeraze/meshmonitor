/**
 * MCOimg pictures sent to a MeshCore channel as group data (#6680).
 *
 * MeshCore One and MCO Advanced send a channel picture with
 * CMD_SEND_CHANNEL_DATA (62) instead of as channel text. The companion hands a
 * received one to its client as RESP_CODE_CHANNEL_DATA_RECV (27 = 0x1B):
 *
 *   [0x1B][snr x4 int8][2 reserved][channel_idx][path_len][data_type u16 LE][data_len][data]
 *
 * (meshcore-dev/MeshCore examples/companion_radio/MyMesh.cpp onChannelDataRecv;
 * docs/companion_protocol.md "Receive Channel Data Datagram".) meshcore.js
 * already parses that frame; this module reads `data`.
 *
 * Under data_type 0x0120 (MCO Advanced, docs/number_allocations.md) `data` is
 * the MCO Advanced envelope (HDDen/meshcore-open docs/CHANNEL_APP_DATA.md):
 *
 *   senderNameLength (varuint) | senderName (UTF-8) | subtypeVersion (u8) | body
 *
 * MCOimg is subtype 1: byte 0x13 is a v3 body, 0x14 a v4 body. We turn them
 * into the same text a channel-text picture carries, so the existing renderer
 * shows them unchanged:
 *   0x13 -> 'im3:' + Base91(0x13 | body)
 *   0x14 -> 'im4:' + Base91(body)
 *
 * The frame carries no timestamp; the caller uses receive time.
 */
import { base91Decode, base91Encode } from './base91.js';
import { detectMcoImage, MCO_IM3_PREFIX, MCO_IM4_PREFIX } from './detect.js';
import { SUBTYPE_VERSION as SUBTYPE_VERSION_V3 } from './v3/constants.js';
import { SUBTYPE_VERSION_V4 } from './v4/constants.js';

/** MeshCore data_type registered to MCO Advanced. */
export const MCO_ADVANCED_DATA_TYPE = 0x0120;
/** Firmware MAX_CHANNEL_DATA_LENGTH (MAX_FRAME_SIZE - 9). */
export const MESHCORE_MAX_CHANNEL_DATA_LENGTH = 167;
const MAX_VARUINT_BYTES = 5;

export interface McoChannelDatagram {
  /** Outer sender name; may be empty. */
  senderName: string;
  /** `im3:` / `im4:` text, the same form a channel-text picture carries. */
  text: string;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

/**
 * Decode an MCOimg group datagram. Returns null for any other data_type,
 * envelope subtype or revision, or a malformed payload.
 */
export function decodeMcoChannelDatagram(
  dataType: number,
  data: ArrayLike<number> | null | undefined,
): McoChannelDatagram | null {
  if (dataType !== MCO_ADVANCED_DATA_TYPE || !data) return null;
  const bytes = Uint8Array.from(data);
  if (bytes.length === 0 || bytes.length > MESHCORE_MAX_CHANNEL_DATA_LENGTH) return null;

  // varuint name length: 7 bits per byte, low group first, bit 7 = more.
  let nameLength = 0;
  let cursor = 0;
  for (;;) {
    if (cursor >= bytes.length || cursor >= MAX_VARUINT_BYTES) return null;
    const b = bytes[cursor];
    nameLength += (b & 0x7f) * 2 ** (7 * cursor);
    cursor += 1;
    if ((b & 0x80) === 0) break;
  }
  // The name must leave room for the subtype byte and at least one body byte.
  if (nameLength > bytes.length - cursor - 2) return null;

  let senderName: string;
  try {
    senderName = utf8.decode(bytes.subarray(cursor, cursor + nameLength));
  } catch {
    return null;
  }
  cursor += nameLength;

  const subtypeVersion = bytes[cursor];
  let text: string;
  if (subtypeVersion === SUBTYPE_VERSION_V3) {
    text = MCO_IM3_PREFIX + base91Encode(bytes.subarray(cursor));
  } else if (subtypeVersion === SUBTYPE_VERSION_V4) {
    text = MCO_IM4_PREFIX + base91Encode(bytes.subarray(cursor + 1));
  } else {
    return null;
  }
  // Same gate a channel-text picture passes before the renderer sees it.
  if (!detectMcoImage(text)) return null;
  return { senderName, text };
}

/**
 * Largest group-data payload the radio sends: `MAX_GROUP_DATA_LENGTH =
 * MAX_PACKET_PAYLOAD - CIPHER_BLOCK_SIZE - 3` (meshcore-dev/MeshCore
 * src/MeshCore.h; docs/companion_protocol.md "Send Channel Data Datagram").
 * 166-167 pass the companion's frame check, then fail on the radio, so the
 * sender keeps to 165.
 */
export const MESHCORE_MAX_GROUP_DATA_LENGTH = 165;
export { MESHCORE_CHANNEL_DATA_MIN_FW_VER } from '../meshcoreMessageLimits.js';
/** CMD_SEND_CHANNEL_DATA (companion_radio MyMesh.cpp). */
export const MESHCORE_CMD_SEND_CHANNEL_DATA = 62;
/** Path length byte that asks the radio to flood (OUT_PATH_UNKNOWN). */
export const MESHCORE_FLOOD_PATH_LEN = 0xff;

function writeVaruint(value: number): number[] {
  const out: number[] = [];
  let v = value;
  do {
    let b = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return out;
}

/**
 * Inverse of {@link decodeMcoChannelDatagram}: the MCO Advanced envelope for a
 * whole `im3:` / `im4:` picture text.
 *   'im3:' + Base91(0x13 | body) -> name envelope | 0x13 | body
 *   'im4:' + Base91(body)        -> name envelope | 0x14 | body
 * Returns null when the text is not one picture, the result would pass
 * {@link MESHCORE_MAX_GROUP_DATA_LENGTH}, or it would not decode back to the
 * same text (the caller then sends the picture as ordinary channel text).
 */
export function encodeMcoChannelDatagram(text: string, senderName: string): Uint8Array | null {
  const out = buildEnvelope(text, senderName);
  if (!out || out.length > MESHCORE_MAX_GROUP_DATA_LENGTH) return null;
  // Base91 has more than one spelling for some byte strings; only send what
  // a receiver turns back into exactly this text.
  if (decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, out)?.text !== text.trim()) return null;
  return out;
}

/**
 * Size in bytes of the group-data payload this picture text would need, with
 * no cap, or null when the text is not one picture. This is the number MeshCore
 * One counts against the 165-byte budget (PixelPaintTransport `.channelData`).
 */
export function mcoChannelDatagramLength(text: string, senderName: string): number | null {
  return buildEnvelope(text, senderName)?.length ?? null;
}

function buildEnvelope(text: string, senderName: string): Uint8Array | null {
  const candidate = detectMcoImage(text);
  if (!candidate) return null;
  const trimmed = text.trim();
  let payload: Uint8Array;
  try {
    payload = base91Decode(trimmed.slice(4));
  } catch {
    return null;
  }
  let app: Uint8Array;
  if (candidate.format === 'im3') {
    if (payload.length < 2 || payload[0] !== SUBTYPE_VERSION_V3) return null;
    app = payload;
  } else {
    app = new Uint8Array(payload.length + 1);
    app[0] = SUBTYPE_VERSION_V4;
    app.set(payload, 1);
  }
  const name = utf8Encoder.encode(senderName);
  const head = writeVaruint(name.length);
  const out = new Uint8Array(head.length + name.length + app.length);
  out.set(head, 0);
  out.set(name, head.length);
  out.set(app, head.length + name.length);
  return out;
}

/**
 * The full CMD_SEND_CHANNEL_DATA frame for a flood send:
 *   [62][channel_idx][0xFF][data_type u16 LE][payload]
 * (docs/companion_protocol.md "Send Channel Data Datagram").
 */
export function buildSendChannelDataFrame(channelIdx: number, dataType: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(5 + payload.length);
  frame[0] = MESHCORE_CMD_SEND_CHANNEL_DATA;
  frame[1] = channelIdx & 0xff;
  frame[2] = MESHCORE_FLOOD_PATH_LEN;
  frame[3] = dataType & 0xff;
  frame[4] = (dataType >> 8) & 0xff;
  frame.set(payload, 5);
  return frame;
}

/**
 * True for a channel row that is our picture sent as group data (#6698): a
 * channel send with no wire timestamp (group data carries none) whose text is
 * one MCOimg picture. A resend rebuilds the datagram from that text. Callers
 * check that the row is ours.
 */
export function isChannelDatagramSend(m: {
  toPublicKey?: string | null;
  senderTimestamp?: number | null;
  text?: string | null;
}): boolean {
  return typeof m.toPublicKey === 'string'
    && m.toPublicKey.startsWith('channel-')
    && m.senderTimestamp == null
    && detectMcoImage(m.text) !== null;
}
