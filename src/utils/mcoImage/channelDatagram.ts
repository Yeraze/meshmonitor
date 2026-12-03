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
import { base91Encode } from './base91.js';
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
