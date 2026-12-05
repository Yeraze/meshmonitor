/**
 * MeshCore GRP_TXT (channel/broadcast text) self-echo crypto (#3979).
 *
 * When a nearby repeater re-floods one of OUR channel messages, our device
 * hears it back as an inbound `PAYLOAD_TYPE_GRP_TXT` (0x05) OTA packet whose
 * relay-hash chain names the repeaters that carried it. To attribute that echo
 * to the SPECIFIC message we sent — and to reject unrelated third-party channel
 * chatter on the same channel — we hold the channel PSK and decrypt the echoed
 * payload, then match the recovered plaintext against what we sent.
 *
 * Wire format (verified against ripplebiz/MeshCore `main`):
 *   GRP_TXT payload = [channel_hash : 1B][MAC : 2B][ciphertext]
 *     - channel_hash = SHA-256(secret)[0]            (Utils/BaseChatMesh.addChannel)
 *     - MAC          = HMAC-SHA256(secret32, ciphertext)[0:2]   (Utils.encryptThenMAC)
 *                      where secret32 = 16-byte PSK zero-padded to 32 bytes
 *     - ciphertext   = AES-128-ECB(secret[0:16], plaintext), zero-padded to 16B
 *   plaintext = timestamp(4 LE) || flags(1, =0x00 for PLAIN group text)
 *               || "<senderName>: <text>"   (NUL-terminated / zero-padded)
 *
 * Repeaters forward the payload byte-for-byte (only `path[]` mutates), so the
 * ciphertext we hear back is identical to what we sent and the decrypt is exact.
 *
 * Server-only (Node `crypto`). Every function is defensive: a malformed,
 * wrong-channel, MAC-failing, or otherwise undecodable frame returns null and
 * NEVER throws, so this can run on the hot inbound-packet path safely.
 */
import { createHash, createHmac, createCipheriv, createDecipheriv } from 'node:crypto';
import { hexToBytes } from '../../utils/meshcorePacketDecode.js';
import { MESHCORE_SECRET_BYTES } from '../../utils/meshcoreHelpers.js';

/** Bytes of channel_hash prefixing a GRP_TXT payload (PATH_HASH_SIZE = 1). */
const CHANNEL_HASH_SIZE = 1;
/** Bytes of MAC (CIPHER_MAC_SIZE = 2). */
export const CIPHER_MAC_SIZE = 2;
/** AES block size — the firmware zero-pads ciphertext to a multiple of this. */
export const AES_BLOCK_SIZE = 16;
/** Plaintext header: timestamp(4 LE) + flags(1). */
const GROUP_TEXT_HEADER_SIZE = 5;
/**
 * Firmware `GroupChannel.secret` is a PUB_KEY_SIZE = 32-byte buffer; the HMAC
 * key is the whole buffer (a 16-byte PSK is zero-padded to 32), while AES uses
 * only the first CIPHER_KEY_SIZE = 16 bytes.
 */
const SECRET_BUFFER_SIZE = 32;

/**
 * The well-known secret of MeshCore's slot-0 "Public" channel. Companion
 * firmware seeds slot 0 with it on every boot (`MyMesh::begin` →
 * `addChannel("Public", PUBLIC_GROUP_PSK)`, base64 `izOH6cXN6mrJ5e26oRXNcg==`)
 * but reports that slot like an empty one, so MeshMonitor stores no PSK for it.
 * Callers use this as the slot-0 fallback when no stored secret exists.
 */
export const MESHCORE_PUBLIC_CHANNEL_SECRET: Uint8Array = new Uint8Array(
  Buffer.from('izOH6cXN6mrJ5e26oRXNcg==', 'base64'),
);

/**
 * Longest text (UTF-8 bytes) a companion channel-recv frame can be trusted to
 * carry whole. The firmware caps the frame at MAX_FRAME_SIZE (172) and cuts the
 * text to fit after an 8-byte (v1) or 11-byte (v3) header, so a text this long
 * may be a truncated copy of the packet body.
 */
const COMPANION_RECV_TEXT_SAFE_BYTES = 160;

/**
 * True when a decrypted GRP_TXT body is the same text the companion reported in
 * its ChannelMsgRecv frame (`"<senderName>: <text>"` in both). Exact match,
 * except that a recv text long enough to have hit the frame cap only needs to
 * be a prefix of the body (a cut mid-character decodes to U+FFFD, stripped).
 */
export function groupTextBodyMatchesRecv(decodedBody: string, recvText: unknown): boolean {
  if (typeof recvText !== 'string' || recvText.length === 0) return false;
  if (decodedBody === recvText) return true;
  if (Buffer.byteLength(recvText, 'utf8') < COMPANION_RECV_TEXT_SAFE_BYTES) return false;
  const trimmed = recvText.replace(/�+$/u, '');
  return trimmed.length > 0 && decodedBody.startsWith(trimmed);
}

/**
 * Identity of ONE physical received copy of an echoed channel packet (#6000):
 * the GRP_TXT payload hex plus the relay chain that copy carried. Repeaters
 * forward the payload byte-for-byte and only append to `path[]`, so the payload
 * alone is shared by every re-flood of one message. Keying on payload alone made
 * the copy via repeater B collide with the copy via repeater A, dropping B. With
 * the path in the key, each distinct relay path is attributed, while hearing the
 * very same copy twice (same payload, same path) is still attributed once
 * (#3979). `pathHops` is the full ordered chain, lowercase hex.
 */
export function channelEchoKey(payloadHex: string, pathHops: readonly string[]): string {
  return `${payloadHex.toLowerCase()}|${pathHops.join(',')}`;
}

/**
 * Derive the 1-byte MeshCore channel hash from a channel secret: the first byte
 * of SHA-256 over the secret (`BaseChatMesh::addChannel`). For MeshMonitor's
 * 16-byte AES-128 PSKs this hashes the 16 stored bytes.
 */
export function deriveMeshCoreChannelHash(secret: Uint8Array): number {
  return createHash('sha256').update(Buffer.from(secret)).digest()[0];
}

/**
 * Split a MeshCore symmetric secret into the AES key (first 16 bytes) and the
 * HMAC key (the secret zero-padded to 32 bytes). Returns null for a too-short
 * secret. Shared by the group-echo path and the DM-echo path (#6195): the
 * `encryptThenMAC` scheme is identical, only the secret's origin differs (a
 * channel PSK vs an X25519 DM shared secret).
 */
export function secretToKeys(secret: Uint8Array): { aesKey: Buffer; hmacKey: Buffer } | null {
  if (secret.length < MESHCORE_SECRET_BYTES) return null;
  const aesKey = Buffer.from(secret.subarray(0, MESHCORE_SECRET_BYTES));
  const hmacKey = Buffer.alloc(SECRET_BUFFER_SIZE);
  Buffer.from(secret).copy(hmacKey, 0, 0, Math.min(secret.length, SECRET_BUFFER_SIZE));
  return { aesKey, hmacKey };
}

export interface DecodedGroupText {
  /** Firmware send-time timestamp (unix seconds, LE) recovered from plaintext. */
  timestamp: number;
  /**
   * The recovered `"<senderName>: <text>"` body. MeshCore prefixes every group
   * message with the sender's node name and a `": "` separator, so a self-echo
   * of our own send decrypts to `"<ourNodeName>: <textWeSent>"`.
   */
  body: string;
}

/**
 * MAC-verify and AES-128-ECB decrypt a raw GRP_TXT payload
 * (`[channel_hash:1][MAC:2][ciphertext]` hex) with a candidate 16-byte channel
 * secret. Returns the recovered `{ timestamp, body }` or null on ANY failure
 * (wrong channel hash, MAC mismatch, malformed structure, non-PLAIN group text,
 * no `": "` separator). NEVER throws.
 */
export function tryDecodeGroupTextPayload(
  payloadHex: string | null | undefined,
  secret: Uint8Array,
): DecodedGroupText | null {
  try {
    if (!payloadHex) return null;
    const keys = secretToKeys(secret);
    if (!keys) return null;

    const payload = hexToBytes(payloadHex);
    if (payload.length < CHANNEL_HASH_SIZE + CIPHER_MAC_SIZE + AES_BLOCK_SIZE) return null;

    // (1) Channel-hash pre-filter — cheap reject for the wrong channel.
    if (payload[0] !== deriveMeshCoreChannelHash(secret)) return null;

    const mac = payload.subarray(CHANNEL_HASH_SIZE, CHANNEL_HASH_SIZE + CIPHER_MAC_SIZE);
    const ciphertext = payload.subarray(CHANNEL_HASH_SIZE + CIPHER_MAC_SIZE);
    if (ciphertext.length === 0 || ciphertext.length % AES_BLOCK_SIZE !== 0) return null;

    // (2) MAC verify: HMAC-SHA256(secret32, ciphertext)[0:2].
    const expected = createHmac('sha256', keys.hmacKey).update(Buffer.from(ciphertext)).digest();
    if (expected[0] !== mac[0] || expected[1] !== mac[1]) return null;

    // (3) AES-128-ECB decrypt. Firmware zero-pads (not PKCS), so no auto-padding.
    const decipher = createDecipheriv('aes-128-ecb', keys.aesKey, null);
    decipher.setAutoPadding(false);
    const plain = Buffer.concat([decipher.update(Buffer.from(ciphertext)), decipher.final()]);
    if (plain.length < GROUP_TEXT_HEADER_SIZE + 1) return null;

    // Group text is TXT_TYPE_PLAIN — the receiver drops anything with the type
    // bits set (`onGroupDataRecv` rejects `(flags >> 2) != 0`). Mirror that.
    if ((plain[GROUP_TEXT_HEADER_SIZE - 1] >> 2) !== 0) return null;

    const timestamp = plain.readUInt32LE(0);
    // Text is NUL-terminated inside the buffer (or ends at the zero padding).
    let end = plain.indexOf(0, GROUP_TEXT_HEADER_SIZE);
    if (end < 0) end = plain.length;
    const body = plain.subarray(GROUP_TEXT_HEADER_SIZE, end).toString('utf8');
    return { timestamp, body };
  } catch {
    return null;
  }
}

/** GRP_DATA plaintext header: data type (u16 LE) + data length (u8). */
const GROUP_DATA_HEADER_SIZE = 3;

/**
 * Largest raw packet the companion hands us as LOG_RX_DATA: firmware
 * `logRxRaw` pushes only when `len + 3 <= MAX_FRAME_SIZE` (176).
 */
export const MESHCORE_RX_LOG_MAX_PACKET = 173;

/** Plaintext length of a GRP_TXT send: 5-byte header + `"<name>: <text>"`. */
export function groupTextPlaintextLength(senderName: string, text: string): number {
  return GROUP_TEXT_HEADER_SIZE + Buffer.byteLength(`${senderName}: ${text}`, 'utf8');
}

/** Plaintext length of a GRP_DATA send: 3-byte header + the datagram. */
export function groupDataPlaintextLength(datagramLength: number): number {
  return GROUP_DATA_HEADER_SIZE + datagramLength;
}

/**
 * Can we ever hear a repeater's echo of this channel send (#6698)? The echo
 * carries at least one path hash, so its smallest form is
 * header(1) + transport codes(4, when scoped) + path_len(1) + one hash
 * (`pathHashWidth` bytes) + channel hash(1) + MAC(2) + the plaintext padded
 * to 16. Over {@link MESHCORE_RX_LOG_MAX_PACKET} the companion never pushes
 * it, so heard-by can't happen and an automatic resend would always fire.
 */
export function isChannelEchoObservable(
  plaintextLength: number,
  opts: { scoped: boolean; pathHashWidth?: number | null },
): boolean {
  const width = Math.max(1, opts.pathHashWidth ?? 1);
  const padded = Math.ceil(plaintextLength / AES_BLOCK_SIZE) * AES_BLOCK_SIZE;
  const packet = 1 + (opts.scoped ? 4 : 0) + 1 + width + CHANNEL_HASH_SIZE + CIPHER_MAC_SIZE + padded;
  return packet <= MESHCORE_RX_LOG_MAX_PACKET;
}

/** A decrypted GRP_DATA (0x06) channel datagram. */
export interface DecodedGroupData {
  dataType: number;
  data: Uint8Array;
}

/** MAC-verify and AES-decrypt a group payload; null on any failure. */
function openGroupPayload(payloadHex: string, secret: Uint8Array): Buffer | null {
  const keys = secretToKeys(secret);
  if (!keys) return null;
  const payload = hexToBytes(payloadHex);
  if (payload.length < CHANNEL_HASH_SIZE + CIPHER_MAC_SIZE + AES_BLOCK_SIZE) return null;
  if (payload[0] !== deriveMeshCoreChannelHash(secret)) return null;
  const mac = payload.subarray(CHANNEL_HASH_SIZE, CHANNEL_HASH_SIZE + CIPHER_MAC_SIZE);
  const ciphertext = payload.subarray(CHANNEL_HASH_SIZE + CIPHER_MAC_SIZE);
  if (ciphertext.length === 0 || ciphertext.length % AES_BLOCK_SIZE !== 0) return null;
  const expected = createHmac('sha256', keys.hmacKey).update(Buffer.from(ciphertext)).digest();
  if (expected[0] !== mac[0] || expected[1] !== mac[1]) return null;
  const decipher = createDecipheriv('aes-128-ecb', keys.aesKey, null);
  decipher.setAutoPadding(false);
  return Buffer.concat([decipher.update(Buffer.from(ciphertext)), decipher.final()]);
}

/**
 * MAC-verify and decrypt a raw GRP_DATA payload (`[channel_hash:1][MAC:2]
 * [ciphertext]` hex) with a candidate channel secret (#6698). The plaintext is
 * `[data_type u16 LE][data_len u8][data]` plus zero padding
 * (`BaseChatMesh::sendGroupData`). Returns null on ANY failure; never throws.
 */
export function tryDecodeGroupDataPayload(
  payloadHex: string | null | undefined,
  secret: Uint8Array,
): DecodedGroupData | null {
  try {
    if (!payloadHex) return null;
    const plain = openGroupPayload(payloadHex, secret);
    if (!plain || plain.length < GROUP_DATA_HEADER_SIZE) return null;
    const len = plain[2];
    if (GROUP_DATA_HEADER_SIZE + len > plain.length) return null;
    return {
      dataType: plain.readUInt16LE(0),
      data: Uint8Array.from(plain.subarray(GROUP_DATA_HEADER_SIZE, GROUP_DATA_HEADER_SIZE + len)),
    };
  } catch {
    return null;
  }
}

/**
 * Build the wire GRP_DATA payload for a channel datagram. The inverse of
 * {@link tryDecodeGroupDataPayload}; used to build test fixtures.
 */
export function encodeGroupDataPayload(secret: Uint8Array, dataType: number, data: Uint8Array): string {
  const keys = secretToKeys(secret);
  if (!keys) throw new Error('channel secret too short');
  if (data.length > 0xff) throw new Error('group data too long');
  const rawLen = GROUP_DATA_HEADER_SIZE + data.length;
  const plain = Buffer.alloc(Math.ceil(rawLen / AES_BLOCK_SIZE) * AES_BLOCK_SIZE);
  plain.writeUInt16LE(dataType & 0xffff, 0);
  plain[2] = data.length;
  Buffer.from(data).copy(plain, GROUP_DATA_HEADER_SIZE);
  const cipher = createCipheriv('aes-128-ecb', keys.aesKey, null);
  cipher.setAutoPadding(false);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const mac = createHmac('sha256', keys.hmacKey).update(ciphertext).digest();
  return Buffer.concat([
    Buffer.from([deriveMeshCoreChannelHash(secret)]),
    mac.subarray(0, CIPHER_MAC_SIZE),
    ciphertext,
  ]).toString('hex');
}

/**
 * Build the wire GRP_TXT payload (`[channel_hash:1][MAC:2][ciphertext]`) for a
 * channel message. This is the exact inverse of {@link tryDecodeGroupTextPayload}
 * — the production decode path is validated end-to-end against fixtures built
 * with this. Returns the payload as a lowercase hex string.
 *
 * @param secret      16-byte AES-128 channel secret.
 * @param senderName  Sender node name (prefixed to the text on the wire).
 * @param text        Message text.
 * @param timestamp   Firmware send timestamp (unix seconds); defaults to now.
 */
export function encodeGroupTextPayload(
  secret: Uint8Array,
  senderName: string,
  text: string,
  timestamp: number = Math.floor(Date.now() / 1000),
): string {
  const keys = secretToKeys(secret);
  if (!keys) throw new Error('channel secret too short');

  const bodyBytes = Buffer.from(`${senderName}: ${text}`, 'utf8');
  const rawLen = GROUP_TEXT_HEADER_SIZE + bodyBytes.length;
  const paddedLen = Math.ceil(rawLen / AES_BLOCK_SIZE) * AES_BLOCK_SIZE;
  const plain = Buffer.alloc(paddedLen); // zero-filled → zero padding
  plain.writeUInt32LE(timestamp >>> 0, 0);
  plain[4] = 0x00; // TXT_TYPE_PLAIN, attempt 0
  bodyBytes.copy(plain, GROUP_TEXT_HEADER_SIZE);

  const cipher = createCipheriv('aes-128-ecb', keys.aesKey, null);
  cipher.setAutoPadding(false);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);

  const mac = createHmac('sha256', keys.hmacKey).update(ciphertext).digest();
  const channelHash = deriveMeshCoreChannelHash(secret);

  const payload = Buffer.concat([
    Buffer.from([channelHash]),
    mac.subarray(0, CIPHER_MAC_SIZE),
    ciphertext,
  ]);
  return payload.toString('hex');
}
