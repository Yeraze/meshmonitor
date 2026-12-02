/**
 * Shared "is this a known public channel?" detection (#4705).
 *
 * The base64 `AQ==` PSK is Meshtastic's 1-byte default key — the one the stock
 * LongFast/MediumFast presets ship with. A channel using it is readable by
 * anyone running default firmware, so it is "public" in every sense that
 * matters, despite technically being encrypted.
 *
 * The constant was previously copy-pasted into four files
 * (`ChannelsConfigSection.tsx`, `ChannelsTab.tsx`, `NodeFilterPopup.tsx`, and
 * server-side `channelView.ts`). This is the shared frontend definition; the
 * server keeps its own copy so server code never imports from `src/components`.
 */

/** Meshtastic's default public PSK: base64 of the single byte 0x01. */
export const DEFAULT_PUBLIC_PSK = 'AQ==';

/**
 * The firmware's expanded `defaultpsk` (16 bytes), which every 1-byte PSK
 * alias 1..255 expands to with its last byte bumped by (index - 1)
 * (`Channels::getKey`). Mirrors `DEFAULT_PSK_EXPANDED` in channelView.ts.
 */
export const DEFAULT_PSK_EXPANDED = '1PG7OiApB1nwvP+rz05pAQ==';

function decodeBase64(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const DEFAULT_PSK_BYTES = decodeBase64(DEFAULT_PSK_EXPANDED)!;

/**
 * True when the PSK belongs to the publicly known default-key family (#6638),
 * matching the firmware's `usesPublicKey()` (meshtastic/firmware#10665):
 *   - any 1-byte PSK 1..255 (`AQ==` is the default; `Ag==`.. are the apps'
 *     "simpleN" keys, all derivable by anyone), or
 *   - a 16-byte key equal to `defaultpsk` in all but its last byte (the
 *     expanded form of those aliases).
 * The 0x00 byte ("encryption off") is not part of the family.
 */
export function isDefaultFamilyPsk(psk: string | null | undefined): boolean {
  if (!psk) return false;
  const k = decodeBase64(psk);
  if (!k) return false;
  if (k.length === 1) return k[0] >= 1;
  if (k.length !== DEFAULT_PSK_BYTES.length) return false;
  for (let i = 0; i < k.length - 1; i++) {
    if (k[i] !== DEFAULT_PSK_BYTES[i]) return false;
  }
  return true;
}

/**
 * Meshtastic's "encryption off" PSK: base64 of the single byte 0x00. The
 * server stores it when a user clears a channel key (#5826); a channel
 * holding it is unencrypted. Mirrors `NO_ENCRYPTION_PSK` in channelView.ts.
 */
export const NO_ENCRYPTION_PSK = 'AA==';

/**
 * Firmware clamps `position_precision` to this many bits on known-public
 * channels (~564 m accuracy).
 *
 * Introduced by meshtastic/firmware#10665 (merged to `develop` 2026-06-14, part
 * of the 2.8 line — NOT in 2.7.x). The firmware enforces it twice: once in
 * `AdminModule.cpp` when the config is saved, and again in `PositionModule.cpp`
 * at transmit time. A client may still *request* a higher value; the radio
 * silently reduces it either way.
 */
export const PUBLIC_CHANNEL_PRECISION_MAX_BITS = 15;

/** Approximate ground accuracy of PUBLIC_CHANNEL_PRECISION_MAX_BITS, in metres. */
export const PUBLIC_CHANNEL_PRECISION_MAX_METERS = 564;

/**
 * True when a channel counts as "known public" for the firmware's precision
 * clamp: either unencrypted, or using a key from the public default-key family
 * (any 1-byte PSK, or the expanded `defaultpsk` family — see
 * `isDefaultFamilyPsk`).
 *
 * Mirrors the firmware's `usesPublicKey()`. Any other key is a private channel
 * and is not clamped.
 */
export function isKnownPublicChannel(psk: string | null | undefined): boolean {
  return pskEncryptionStatus(psk) !== 'secure';
}

export type PskEncryptionStatus = 'none' | 'default' | 'secure';

/**
 * Classify a raw base64 PSK (#5826). The one client-side reading of a key:
 *   - 'none'    no key, or the `AA==` "encryption off" byte
 *   - 'default' a publicly known key: `AQ==`, any other 1-byte alias, or the
 *               expanded default-key family (#6638)
 *   - 'secure'  any other (custom) key
 * Mirrors `getEncryptionStatus` in src/server/utils/channelView.ts.
 */
export function pskEncryptionStatus(psk: string | null | undefined): PskEncryptionStatus {
  if (psk == null || psk === '' || psk === NO_ENCRYPTION_PSK) return 'none';
  if (isDefaultFamilyPsk(psk)) return 'default';
  return 'secure';
}

/** True when the PSK is a private (custom) key, i.e. neither off nor the public default. */
export function hasPrivatePsk(psk: string | null | undefined): boolean {
  return pskEncryptionStatus(psk) === 'secure';
}

/**
 * True when this precision setting will be silently reduced by 2.8+ firmware.
 *
 * Deliberately NOT firmware-version-gated: MeshMonitor generally cannot know
 * the target node's firmware version when configuring a remote channel, and the
 * warning is useful in both directions — it tells 2.7 users the constraint is
 * coming, and explains to 2.8 users why their setting reduced itself.
 */
export function exceedsPublicChannelPrecisionClamp(
  psk: string | null | undefined,
  precisionBits: number,
): boolean {
  return isKnownPublicChannel(psk) && precisionBits > PUBLIC_CHANNEL_PRECISION_MAX_BITS;
}
