/**
 * What a node's identity says about its firmware when it never reported a
 * version (#6950). Most nodes heard over RF never do: NodeInfo carries none.
 *
 * - Firmware 2.8+ derives the node number from the public key
 *   (`crc32(public_key)`); older firmware takes it from the MAC, so a match by
 *   chance is about 1 in 2^32.
 * - Only 2.8+ signs packets, and only with the Balanced or Strict policy.
 *
 * This proves a 2.8 IDENTITY, not an exact version.
 *
 * Browser-safe on purpose: no Node `crypto` or `Buffer`. The UI imports it.
 */
import { isFirmwareAtLeast, parseFirmwareVersion } from './firmwareVersion.js';

/**
 * Standard CRC-32 (CRC-32/ISO-HDLC, a.k.a. zlib crc32): reflected, polynomial
 * 0xEDB88320, init 0xFFFFFFFF, final XOR 0xFFFFFFFF. Hand-rolled because it
 * also runs in the browser, where Node's `zlib.crc32` does not exist.
 */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * The NodeNum a Meshtastic 2.8+ node derives from its public key, or null when
 * the key is missing/malformed. Firmware `NodeDB::createNewIdentity()` sets
 * `my_node_num = crc32Buffer(public_key.bytes, 32)` with no byte-swap, so the
 * on-wire NodeNum equals `crc32(rawKey) >>> 0` (verified against firmware
 * `develop`; the router's XEdDSA check compares the same value to `packet.from`).
 * Pre-2.8 NodeNums were MAC-derived and key-independent, so a stored NodeNum
 * equal to this value is a ~1-in-2^32-reliable "this is the node's canonical
 * 2.8 identity" signal.
 */
export function nodeNumFromPublicKey(publicKey: string | null | undefined): number | null {
  if (!publicKey) return null;
  try {
    const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'));
    if (raw.length !== 32) return null;
    return crc32(Uint8Array.from(raw, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/**
 * - `signing`: a signature from this node was verified (2.8+, signing on)
 * - `v28`: node number matches the key (2.8+)
 * - `pre28`: has a key, but the number does not come from it
 * - `unknown`: no usable key
 */
export type FirmwareIdentity = 'signing' | 'v28' | 'pre28' | 'unknown';

export interface FirmwareIdentityInput {
  nodeNum: number;
  publicKey?: string | null;
  hasXeddsaSigned?: boolean | null;
}

export function classifyFirmwareIdentity(n: FirmwareIdentityInput): FirmwareIdentity {
  if (n.hasXeddsaSigned) return 'signing';
  const derived = nodeNumFromPublicKey(n.publicKey);
  if (derived === null) return 'unknown';
  return derived === Number(n.nodeNum) >>> 0 ? 'v28' : 'pre28';
}

export type FirmwareGeneration = 'v28' | 'pre28' | 'unknown';

/** 2.8+ or older: the reported version when it can be read, else the identity. */
export function firmwareGeneration(
  n: FirmwareIdentityInput & { firmwareVersion?: string | null },
): FirmwareGeneration {
  if (parseFirmwareVersion(n.firmwareVersion)) {
    return isFirmwareAtLeast(n.firmwareVersion, 2, 8) ? 'v28' : 'pre28';
  }
  const identity = classifyFirmwareIdentity(n);
  return identity === 'signing' ? 'v28' : identity;
}
