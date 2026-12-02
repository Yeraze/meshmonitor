import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PUBLIC_PSK,
  PUBLIC_CHANNEL_PRECISION_MAX_BITS,
  isKnownPublicChannel,
  exceedsPublicChannelPrecisionClamp,
  NO_ENCRYPTION_PSK,
  pskEncryptionStatus,
  hasPrivatePsk,
  DEFAULT_PSK_EXPANDED,
} from './publicChannel';

/**
 * #4705 — firmware 2.8 clamps position precision to 15 bits on known-public
 * channels. Getting "public" wrong in either direction is a real problem:
 * too broad and we nag users on private channels that are never clamped;
 * too narrow and we stay silent while the radio quietly discards their setting.
 */
describe('isKnownPublicChannel', () => {
  it('treats the default PSK as public', () => {
    expect(isKnownPublicChannel(DEFAULT_PUBLIC_PSK)).toBe(true);
    expect(DEFAULT_PUBLIC_PSK).toBe('AQ==');
  });

  it('treats an absent or empty PSK as public (no encryption at all)', () => {
    expect(isKnownPublicChannel('')).toBe(true);
    expect(isKnownPublicChannel(null)).toBe(true);
    expect(isKnownPublicChannel(undefined)).toBe(true);
  });

  it('treats any custom PSK as private', () => {
    expect(isKnownPublicChannel('AQAAAAAAAAAAAAAAAAAAAA==')).toBe(false);
    expect(isKnownPublicChannel('c2VjcmV0LWtleS1oZXJl')).toBe(false);
  });

  it('is case-sensitive — base64 is, and a differing case is a different key', () => {
    // A 1-byte value is always a public alias whatever its case ('aq==' is
    // byte 0x6A, alias 106 — #6638), so check case on the 16-byte form.
    expect(isKnownPublicChannel('1pg7oiapb1nwvp+rz05paq==')).toBe(false);
  });
});

describe('exceedsPublicChannelPrecisionClamp', () => {
  it('warns above the clamp on a public channel', () => {
    expect(exceedsPublicChannelPrecisionClamp(DEFAULT_PUBLIC_PSK, 32)).toBe(true);
    expect(exceedsPublicChannelPrecisionClamp('', 16)).toBe(true);
  });

  it('warns for an absent PSK, not just an empty string', () => {
    // A channel object may carry `psk: null` or omit it entirely; both mean
    // unencrypted, and both are clamped by the firmware.
    expect(exceedsPublicChannelPrecisionClamp(null, 32)).toBe(true);
    expect(exceedsPublicChannelPrecisionClamp(undefined, 32)).toBe(true);
  });

  it('does not warn at or below the clamp', () => {
    expect(exceedsPublicChannelPrecisionClamp(DEFAULT_PUBLIC_PSK, PUBLIC_CHANNEL_PRECISION_MAX_BITS)).toBe(false);
    expect(exceedsPublicChannelPrecisionClamp(DEFAULT_PUBLIC_PSK, 10)).toBe(false);
    expect(exceedsPublicChannelPrecisionClamp(DEFAULT_PUBLIC_PSK, 0)).toBe(false);
  });

  it('never warns on a private channel, even at full precision', () => {
    // Private channels are not clamped by the firmware, so 32 is legitimate.
    expect(exceedsPublicChannelPrecisionClamp('c2VjcmV0LWtleS1oZXJl', 32)).toBe(false);
  });

  it('pins the clamp at 15 bits', () => {
    // Matches meshtastic/firmware#10665; if firmware changes this, the
    // warning text's "~564 m" figure has to move with it.
    expect(PUBLIC_CHANNEL_PRECISION_MAX_BITS).toBe(15);
  });
});

// #5826: a cleared Meshtastic key is stored as AA== (the 0x00 "encryption
// off" byte). Every client reading of a key must treat it as no key.
describe('AA== "encryption off" key (#5826)', () => {
  it('is a known-public channel, so the precision clamp still warns', () => {
    expect(NO_ENCRYPTION_PSK).toBe('AA==');
    expect(isKnownPublicChannel('AA==')).toBe(true);
    expect(exceedsPublicChannelPrecisionClamp('AA==', 32)).toBe(true);
  });

  it('pskEncryptionStatus classifies every key form', () => {
    expect(pskEncryptionStatus(null)).toBe('none');
    expect(pskEncryptionStatus(undefined)).toBe('none');
    expect(pskEncryptionStatus('')).toBe('none');
    expect(pskEncryptionStatus('AA==')).toBe('none');
    expect(pskEncryptionStatus(DEFAULT_PUBLIC_PSK)).toBe('default');
    expect(pskEncryptionStatus('BwcHBwcHBwcHBwcHBwcHBw==')).toBe('secure');
  });

  it('treats the whole default-key family as public, like firmware usesPublicKey() (#6638)', () => {
    // 1-byte aliases 1..255 ("simpleN" in the apps)
    for (const b64 of ['Ag==', 'Aw==', 'Ww==', '/w==']) {
      expect(pskEncryptionStatus(b64)).toBe('default');
      expect(isKnownPublicChannel(b64)).toBe(true);
      expect(hasPrivatePsk(b64)).toBe(false);
    }
    expect(exceedsPublicChannelPrecisionClamp('Ag==', 32)).toBe(true);
    // Expanded default key, and its last-byte variants
    expect(pskEncryptionStatus(DEFAULT_PSK_EXPANDED)).toBe('default');
    expect(pskEncryptionStatus('1PG7OiApB1nwvP+rz05pAg==')).toBe('default');
    expect(pskEncryptionStatus('1PG7OiApB1nwvP+rz05p/w==')).toBe('default');
    // Differs earlier than the last byte -> custom
    expect(pskEncryptionStatus('1PG7OiApB1nwvP+rz06pAQ==')).toBe('secure');
    // 32-byte key starting with defaultpsk -> custom
    expect(pskEncryptionStatus('1PG7OiApB1nwvP+rz05pAdTxuzogKQdZ8Lz/q89OaQE=')).toBe('secure');
    // Invalid base64 -> custom, not a throw
    expect(pskEncryptionStatus('not base64!')).toBe('secure');
  });

  it('hasPrivatePsk is true only for a custom key', () => {
    expect(hasPrivatePsk('AA==')).toBe(false);
    expect(hasPrivatePsk('AQ==')).toBe(false);
    expect(hasPrivatePsk('')).toBe(false);
    expect(hasPrivatePsk(null)).toBe(false);
    expect(hasPrivatePsk('BwcHBwcHBwcHBwcHBwcHBw==')).toBe(true);
  });
});
