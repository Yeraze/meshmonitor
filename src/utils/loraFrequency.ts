/**
 * Calculate LoRa frequency from region, channel number, and bandwidth
 *
 * Uses the official Meshtastic formula from RadioInterface.cpp:
 *   freq = freqStart + (bw / 2000) + (channel_num * (bw / 1000))
 *
 * Where:
 * - freqStart: Region's starting frequency (MHz)
 * - bw: Bandwidth in kHz (e.g., 250 for LongFast, 125 for LongSlow)
 * - channel_num: Frequency slot (0-based, derived from 1-based channelNum)
 *
 * Note: Meshtastic protobuf uses 1-based channelNum (1 = first channel, 0 = use hash algorithm).
 * When channelNum is 0, the firmware hashes the primary channel name using the DJB2 algorithm
 * and takes modulo numChannels to determine the default frequency slot.
 * This function accepts the raw 1-based value from the device and converts it.
 *
 * References:
 * - https://github.com/meshtastic/firmware/blob/master/src/mesh/RadioInterface.cpp
 * - https://meshtastic.org/docs/overview/radio-settings/
 *
 * @param region - Region code (1=US, 2=EU_433, 3=EU_868, etc.)
 * @param channelNum - Channel number from Meshtastic config (1-based, 0 = hash algorithm)
 * @param overrideFrequency - Override frequency in MHz (takes precedence if > 0)
 * @param frequencyOffset - Frequency offset in MHz to add to calculated frequency
 * @param bandwidth - Bandwidth in kHz (default 250 for LongFast preset)
 * @param channelName - Primary channel name (used for hash when channelNum is 0)
 * @param modemPreset - Modem preset number (used to derive channel name when name is empty)
 * @returns Formatted frequency string (e.g., "906.875 MHz") or "Unknown"/"Invalid channel"
 */
export function calculateLoRaFrequency(
  region: number,
  channelNum: number,
  overrideFrequency: number,
  frequencyOffset: number,
  bandwidth: number = 250, // Only consulted for a custom config (see usePreset)
  channelName?: string,
  modemPreset?: number,
  usePreset?: boolean
): string {
  // If overrideFrequency is set (non-zero), use it (takes precedence over calculated frequency)
  if (overrideFrequency && overrideFrequency > 0) {
    const freq = overrideFrequency + (frequencyOffset || 0);
    return `${freq.toFixed(3)} MHz`;
  }

  // Region frequency bounds from Meshtastic firmware RadioInterface.cpp
  // Reference: RDEF macros - https://github.com/meshtastic/firmware/blob/master/src/mesh/RadioInterface.cpp
  // Enum values from: https://github.com/meshtastic/protobufs/blob/master/meshtastic/config.proto
  const regionFrequencyBounds: { [key: number]: [number, number] } = {
    1: [902.0, 928.0],       // US: 902-928 MHz (FCC Part 15)
    2: [433.0, 434.0],       // EU_433: 433-434 MHz
    3: [869.4, 869.65],      // EU_868: 869.4-869.65 MHz (EN300220)
    4: [470.0, 510.0],       // CN: 470-510 MHz
    5: [920.5, 923.5],       // JP: 920.5-923.5 MHz
    6: [915.0, 928.0],       // ANZ: 915-928 MHz
    7: [920.0, 923.0],       // KR: 920-923 MHz
    8: [920.0, 925.0],       // TW: 920-925 MHz
    9: [868.7, 869.2],       // RU: 868.7-869.2 MHz
    10: [865.0, 867.0],      // IN: 865-867 MHz
    11: [864.0, 868.0],      // NZ_865: 864-868 MHz
    12: [920.0, 925.0],      // TH: 920-925 MHz
    13: [2400.0, 2483.5],    // LORA_24: 2.4 GHz ISM (SX128x only)
    14: [433.0, 434.7],      // UA_433: 433-434.7 MHz
    15: [868.0, 868.6],      // UA_868: 868-868.6 MHz
    16: [433.0, 435.0],      // MY_433: 433-435 MHz
    17: [919.0, 924.0],      // MY_919: 919-924 MHz
    18: [917.0, 925.0],      // SG_923: 917-925 MHz
    19: [433.0, 434.7],      // PH_433: 433-434.7 MHz
    20: [868.0, 869.4],      // PH_868: 868-869.4 MHz
    21: [915.0, 918.0],      // PH_915: 915-918 MHz
    22: [433.05, 434.79],    // ANZ_433: 433.05-434.79 MHz
    23: [433.075, 434.775],  // KZ_433: 433.075-434.775 MHz
    24: [863.0, 868.0],      // KZ_863: 863-868 MHz
    25: [865.0, 868.0],      // NP_865: 865-868 MHz
    26: [902.0, 907.5],      // BR_902: 902-907.5 MHz
    27: [144.0, 146.0],      // ITU1_2M: ITU Region 1 Amateur 2m
    28: [144.0, 148.0],      // ITU2_2M: ITU Region 2 Amateur 2m
    29: [865.6, 867.6],      // EU_866: EU 866MHz SRD (2.5% duty)
    30: [873.4, 876.0],      // EU_874: EU 874MHz SRD (Decision 2022/172 Band 1, awaiting firmware)
    31: [917.4, 919.4],      // EU_917: EU 917MHz SRD (Decision 2022/172 Band 4, awaiting firmware)
    32: [869.4, 869.65],     // EU_N_868: EU 868MHz Narrow (mandates LITE/NARROW preset)
    33: [144.0, 148.0],      // ITU3_2M: ITU Region 3 Amateur 2m (firmware#10627, on develop / awaiting release)
    34: [430.0, 440.0],      // ITU1_70CM: ITU Region 1 Amateur 70cm (firmware#10627, on develop / awaiting release)
    35: [420.0, 450.0],      // ITU2_70CM: ITU Region 2 Amateur 70cm (firmware#10627, on develop / awaiting release)
    36: [430.0, 450.0],      // ITU3_70CM: ITU Region 3 Amateur 70cm (firmware#10627, on develop / awaiting release)
    37: [220.0, 225.0]       // ITU2_125CM: ITU Region 2 Amateur 1.25m (on develop / awaiting release)
  };

  if (!region || region === 0) {
    return 'Unknown';
  }

  const bounds = regionFrequencyBounds[region];
  if (!bounds) {
    return 'Unknown';
  }

  const [freqStart, freqEnd] = bounds;

  const bw = resolveBandwidthKHz(bandwidth, modemPreset, usePreset, region === LORA_24_REGION);

  // Calculate channel spacing based on bandwidth (bw is in kHz)
  const channelSpacing = bw / 1000; // Convert to MHz

  // Calculate maximum number of channels that fit in the frequency range
  const numChannels = Math.floor((freqEnd - freqStart) / channelSpacing);

  // Validate channelNum (must be >= 0; 0 = hash algorithm, 1+ = explicit)
  if (channelNum < 0) {
    return 'Invalid channel';
  }

  // Convert Meshtastic 1-based channelNum to 0-based slot index
  // Firmware: channel_num = (channelNum ? channelNum - 1 : hash(channelName)) % numChannels
  let slotIndex: number;
  if (channelNum > 0) {
    slotIndex = channelNum - 1;
  } else {
    // When channelNum is 0, firmware uses DJB2 hash of the channel name.
    // If the channel name is empty (default config), derive it from the modem preset.
    const hashName = channelName || getModemPresetChannelName(modemPreset);
    if (hashName) {
      slotIndex = djb2Hash(hashName) % numChannels;
    } else {
      // No channel name or preset available — can't compute hash, fall back to slot 0
      slotIndex = 0;
    }
  }

  // Validate slot index
  if (slotIndex < 0 || slotIndex >= numChannels) {
    return 'Invalid channel';
  }

  // Official Meshtastic formula from RadioInterface.cpp:
  // freq = freqStart + (bw / 2000) + (channel_num * (bw / 1000))
  const halfBwOffset = bw / 2000; // Half bandwidth in MHz
  const calculatedFreq = freqStart + halfBwOffset + (slotIndex * channelSpacing) + (frequencyOffset || 0);

  return `${calculatedFreq.toFixed(3)} MHz`;
}

/**
 * Modem preset enum value -> protobuf name. Source of truth:
 * meshtastic/protobufs `config.proto` `Config.LoRaConfig.ModemPreset`.
 *
 * CANONICAL COPY — the read-only device-config panel (`deviceAdminService`) and
 * the backup/restore enum mappings (`deviceBackupService`) both read from here.
 * Those were independent hand-maintained literals that had each drifted at
 * `SHORT_TURBO`, so a node on any preset >= 9 rendered as "Unknown (9)" and
 * backed up as a bare number. Do not fork this table again.
 */
export const MODEM_PRESET_NAMES: { [key: number]: string } = {
  0: 'LONG_FAST',
  1: 'LONG_SLOW',      // deprecated in firmware 2.7, retained for legacy enum values
  2: 'VERY_LONG_SLOW', // deprecated in firmware 2.5, retained for legacy enum values
  3: 'MEDIUM_SLOW',
  4: 'MEDIUM_FAST',
  5: 'SHORT_SLOW',
  6: 'SHORT_FAST',
  7: 'LONG_MODERATE',
  8: 'SHORT_TURBO',
  9: 'LONG_TURBO',
  10: 'LITE_FAST',
  11: 'LITE_SLOW',
  12: 'NARROW_FAST',
  13: 'NARROW_SLOW',
  14: 'TINY_FAST',
  15: 'TINY_SLOW',
  16: 'MEDIUM_TURBO'
};

/**
 * `LONG_TURBO` -> `Long Turbo`, for the read-only LoRa config display. Derived
 * rather than hand-listed so a new preset shows a real name the moment it is
 * added to MODEM_PRESET_NAMES. Returns undefined for an unmapped value so the
 * caller can render its own "Unknown (n)" fallback.
 */
export function modemPresetDisplayName(preset: number): string | undefined {
  const name = MODEM_PRESET_NAMES[preset];
  if (!name) return undefined;
  return name
    .split('_')
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join(' ');
}

/** RegionCode for the 2.4 GHz wide-LoRa band, which uses wider preset bandwidths. */
const LORA_24_REGION = 13;

/**
 * Modem-preset LoRa bandwidth in kHz, mirroring the firmware's
 * `modemPresetToParams()` switch (`src/mesh/MeshRadio.h`). `normal` = the
 * sub-GHz bands; `wide` = 2.4 GHz wide-LoRa (LORA_24).
 *
 * CANONICAL COPY — `src/components/configuration/constants.ts` re-exports
 * `getPresetBandwidthKHz` from here; do not fork this table. It lives in
 * `src/utils/` rather than the frontend tree because the server needs it too
 * (frequency display, source radio summary) and `src/components/**` is not in
 * `tsconfig.server.json`'s include set.
 *
 * LITE_*, NARROW_*, TINY_* and MEDIUM_TURBO exist from firmware 2.8 (verified
 * against v2.8.1 and `develop`, #5547); they keep the same bandwidth on the
 * 2.4 GHz band, as firmware does not widen them. Presets the switch does not
 * implement (VERY_LONG_SLOW, and every 2.8-only preset on older firmware) fall
 * through to the LONG_FAST default — see DEFAULT_PRESET_BW — which is exactly
 * what firmware does with them.
 */
const PRESET_BANDWIDTH_KHZ: Record<number, { normal: number; wide: number }> = {
  0: { normal: 250, wide: 812.5 },   // LONG_FAST (default)
  1: { normal: 125, wide: 406.25 },  // LONG_SLOW
  3: { normal: 250, wide: 812.5 },   // MEDIUM_SLOW
  4: { normal: 250, wide: 812.5 },   // MEDIUM_FAST
  5: { normal: 250, wide: 812.5 },   // SHORT_SLOW
  6: { normal: 250, wide: 812.5 },   // SHORT_FAST
  7: { normal: 125, wide: 406.25 },  // LONG_MODERATE
  8: { normal: 500, wide: 1625 },    // SHORT_TURBO
  9: { normal: 500, wide: 1625 },    // LONG_TURBO
  10: { normal: 125, wide: 125 },    // LITE_FAST   (2.8+)
  11: { normal: 125, wide: 125 },    // LITE_SLOW   (2.8+)
  12: { normal: 62.5, wide: 62.5 },  // NARROW_FAST (2.8+)
  13: { normal: 62.5, wide: 62.5 },  // NARROW_SLOW (2.8+)
  14: { normal: 15.6, wide: 15.6 },  // TINY_FAST   (2.8+)
  15: { normal: 15.6, wide: 15.6 },  // TINY_SLOW   (2.8+)
  16: { normal: 500, wide: 1625 }    // MEDIUM_TURBO (2.8+)
};
const DEFAULT_PRESET_BW = { normal: 250, wide: 812.5 }; // LONG_FAST fallback

/**
 * LoRa bandwidth (kHz) firmware would use for the given modem preset, matching
 * modemPresetToParams(). Unknown/unimplemented presets fall back to LONG_FAST.
 */
export function getPresetBandwidthKHz(preset: number, wideLora: boolean): number {
  const bw = PRESET_BANDWIDTH_KHZ[preset] ?? DEFAULT_PRESET_BW;
  return wideLora ? bw.wide : bw.normal;
}

/**
 * The bandwidth (kHz) the radio is ACTUALLY running at, which is not always the
 * `bandwidth` field.
 *
 * `config.proto` on `use_preset`: "When enabled, the `modem_preset` fields will
 * be adhered to, else the `bandwidth`/`spread_factor`/`coding_rate` will be
 * taken from their respective manually defined fields." Firmware therefore
 * ignores those three fields whenever `use_preset` is set, and it does NOT
 * write the preset's parameters back into them — they keep whatever was last
 * stored. A bench RAK4631 on LONG_TURBO was observed reporting
 * `bandwidth: 250, spread_factor: 9, coding_rate: 5` (MEDIUM_FAST's parameters)
 * while transmitting on LONG_TURBO's 500 kHz.
 *
 * So a reader MUST NOT trust `bandwidth` just because it is non-zero. The
 * channel grid is bandwidth-spaced, and taking that stale 250 put the node two
 * slots and 3.375 MHz away from where it actually was.
 *
 * `usePreset` left undefined means the caller does not know; the explicit field
 * is then preferred when set, falling back to the preset.
 */
export function resolveBandwidthKHz(
  bandwidth: number,
  modemPreset: number | undefined,
  usePreset: boolean | undefined,
  wideLora: boolean
): number {
  if (usePreset !== true && bandwidth > 0) return bandwidth;
  return getPresetBandwidthKHz(modemPreset ?? 0, wideLora);
}

/**
 * Map modem preset enum values to the CamelCase channel names the Meshtastic
 * firmware derives when a channel has no explicit name. These strings feed
 * DJB2 hashing (frequency-slot calculation, channel hash) and MQTT channelId
 * derivation, so they MUST match the firmware byte-for-byte.
 *
 * CANONICAL COPY — the server (`constants/meshtastic.ts`) and the Virtual Node
 * server re-export this map; do not fork it again.
 *
 * Source of truth: meshtastic/firmware `src/DisplayFormatters.cpp`,
 * `getModemPresetDisplayName(preset, useShortName=false, usePreset)` —
 * reached via `Channels::getName()` for unnamed channels. Verified against
 * firmware `develop` 2026-07-19 (#3854/#4200 follow-up). Note the firmware
 * string for LONG_MODERATE is "LongMod" (NOT "LongModerate" — the value this
 * map carried until then, which produced wrong hashes for that preset).
 */
export const MODEM_PRESET_CHANNEL_NAMES: { [key: number]: string } = {
  0: 'LongFast',
  1: 'LongSlow',      // deprecated in firmware 2.7, retained for legacy enum values
  2: 'VeryLongSlow',  // deprecated in firmware 2.5, retained for legacy enum values
  3: 'MediumSlow',
  4: 'MediumFast',
  5: 'ShortSlow',
  6: 'ShortFast',
  7: 'LongMod',
  8: 'ShortTurbo',
  9: 'LongTurbo',
  10: 'LiteFast',
  11: 'LiteSlow',
  12: 'NarrowFast',
  13: 'NarrowSlow',
  14: 'TinyFast',
  15: 'TinySlow',
  16: 'MediumTurbo',  // firmware 2.8 (#10988); numerically ahead of the protobufs repo enum
};

export function getModemPresetChannelName(modemPreset?: number): string | undefined {
  if (modemPreset === undefined || modemPreset === null) return undefined;
  return MODEM_PRESET_CHANNEL_NAMES[modemPreset];
}

/**
 * Numeric center frequency (MHz) for a Meshtastic LoRa config, or `null` when
 * it can't be computed (region unset/unknown, invalid channel). Honors
 * `overrideFrequency` (delegates to `calculateLoRaFrequency`, which already
 * does) so the region-bounds table / DJB2 slot math is not duplicated here —
 * this is a thin numeric sibling of the existing string formatter
 * (#4111 P3 WP-1).
 */
export function loRaCenterFrequencyMhz(
  region: number,
  channelNum: number,
  overrideFrequency: number,
  frequencyOffset: number,
  bandwidth: number = 250,
  channelName?: string,
  modemPreset?: number,
  usePreset?: boolean
): number | null {
  const formatted = calculateLoRaFrequency(
    region,
    channelNum,
    overrideFrequency,
    frequencyOffset,
    bandwidth,
    channelName,
    modemPreset,
    usePreset
  );
  const freq = parseFloat(formatted);
  return Number.isFinite(freq) ? freq : null;
}

/**
 * RegionCode → short name (e.g. 1 → "US"), for provenance hints (#4111 P3
 * WP-1). Values mirror the region comments in `regionFrequencyBounds` above,
 * which mirror `meshtastic/protobufs` `config.proto`'s `Config.LoRaConfig.RegionCode`.
 */
export const REGION_SHORT_NAME: Record<number, string> = {
  1: 'US',
  2: 'EU_433',
  3: 'EU_868',
  4: 'CN',
  5: 'JP',
  6: 'ANZ',
  7: 'KR',
  8: 'TW',
  9: 'RU',
  10: 'IN',
  11: 'NZ_865',
  12: 'TH',
  13: 'LORA_24',
  14: 'UA_433',
  15: 'UA_868',
  16: 'MY_433',
  17: 'MY_919',
  18: 'SG_923',
  19: 'PH_433',
  20: 'PH_868',
  21: 'PH_915',
  22: 'ANZ_433',
  23: 'KZ_433',
  24: 'KZ_863',
  25: 'NP_865',
  26: 'BR_902',
  27: 'ITU1_2M',
  28: 'ITU2_2M',
  29: 'EU_866',
  30: 'EU_874',
  31: 'EU_917',
  32: 'EU_N_868',
  33: 'ITU3_2M',
  34: 'ITU1_70CM',
  35: 'ITU2_70CM',
  36: 'ITU3_70CM',
  37: 'ITU2_125CM',
};

/**
 * Every RegionCode → protobuf enum name, including 0 (UNSET), for readers that
 * show or export the configured region. `REGION_SHORT_NAME` leaves UNSET out
 * because its callers treat a missing name as "no region". Kept in step with
 * the protobuf by `regionCodeMapping.test.ts` (#7031).
 */
export const REGION_CODE_NAMES: Record<number, string> = {
  0: 'UNSET',
  ...REGION_SHORT_NAME,
};

/**
 * DJB2 hash algorithm — matches the Meshtastic firmware's hash() function
 * in RadioInterface.cpp. Used to compute the default frequency slot when
 * channelNum is 0 (not explicitly set by the user).
 *
 * Reference: https://github.com/meshtastic/firmware/blob/master/src/mesh/RadioInterface.cpp
 *   uint32_t hash(const char *str) {
 *     uint32_t hash = 5381;
 *     int c;
 *     while ((c = *str++) != 0)
 *       hash = ((hash << 5) + hash) + (unsigned char)c;
 *     return hash;
 *   }
 */
export function djb2Hash(str: string): number {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    // Use unsigned 32-bit arithmetic: hash * 33 + charCode
    hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
  }
  return hash;
}
