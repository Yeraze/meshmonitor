/**
 * Constant data for ConfigurationTab components
 */
import type { RoleOption, ModemPresetOption, RegionOption } from './types';
import { getPresetBandwidthKHz } from '../../utils/loraFrequency';
import { parseFirmwareVersion, isParsedFirmwareAtLeast } from '../../utils/firmwareVersion';

export const ROLE_OPTIONS: RoleOption[] = [
  {
    value: 0,
    name: 'CLIENT',
    shortDesc: 'App connected or stand alone messaging device. Rebroadcasts packets when no other node has done so.',
    description: 'General use for individuals needing to communicate over the Meshtastic network with support for client applications.'
  },
  {
    value: 1,
    name: 'CLIENT_MUTE',
    shortDesc: 'Device that does not forward packets from other devices.',
    description: 'Situations where a device needs to participate in the network without assisting in packet routing, reducing network load.'
  },
  {
    value: 2,
    name: 'ROUTER',
    shortDesc: 'Infrastructure node for extending network coverage by always rebroadcasting packets once. Visible in Nodes list.',
    description: 'Best positioned in strategic locations to maximize the network\'s overall coverage. Device is shown in topology.'
  },
  {
    value: 5,
    name: 'TRACKER',
    shortDesc: 'Broadcasts GPS position packets as priority.',
    description: 'Tracking the location of individuals or assets, especially in scenarios where timely and efficient location updates are critical.'
  },
  {
    value: 6,
    name: 'SENSOR',
    shortDesc: 'Broadcasts telemetry packets as priority.',
    description: 'Deploying in scenarios where gathering environmental or other sensor data is crucial, with efficient power usage and frequent updates.'
  },
  {
    value: 7,
    name: 'TAK',
    shortDesc: 'Optimized for ATAK system communication, reduces routine broadcasts.',
    description: 'Integration with ATAK systems (via the Meshtastic ATAK Plugin) for communication in tactical or coordinated operations.'
  },
  {
    value: 8,
    name: 'CLIENT_HIDDEN',
    shortDesc: 'Device that only broadcasts as needed for stealth or power savings.',
    description: 'Use in stealth/hidden deployments or to reduce airtime/power consumption while still participating in the network.'
  },
  {
    value: 9,
    name: 'LOST_AND_FOUND',
    shortDesc: 'Broadcasts location as message to default channel regularly to assist with device recovery.',
    description: 'Used for recovery efforts of a lost device.'
  },
  {
    value: 10,
    name: 'TAK_TRACKER',
    shortDesc: 'Enables automatic TAK PLI broadcasts and reduces routine broadcasts.',
    description: 'Standalone PLI integration with ATAK systems for communication in tactical or coordinated operations.'
  },
  {
    value: 11,
    name: 'ROUTER_LATE',
    shortDesc: 'Infrastructure node that always rebroadcasts packets once but only after all other modes, ensuring additional coverage for local clusters. Visible in Nodes list.',
    description: 'Ideal for covering dead spots or ensuring reliability for a cluster of nodes where placement doesn\'t benefit the broader mesh. Device is shown in topology.'
  },
  {
    value: 12,
    name: 'CLIENT_BASE',
    shortDesc: 'Personal base station: always rebroadcasts packets from or to its favorited nodes. Handles all other packets like CLIENT.',
    description: 'Use for stronger attic/roof "base station" nodes to distribute messages more widely from your own weaker, indoor, or less-well-positioned nodes.'
  }
];

// Parameters mirror the firmware's `modemPresetToParams()` switch
// (meshtastic/firmware `src/mesh/MeshRadio.h`, verified against `develop`
// 2026-10-03). The `value` is the wire enum (`Config.LoRaConfig.ModemPreset`)
// and must never change. LITE_*, NARROW_* and TINY_* exist only in firmware
// 2.8+ and are region-locked there — see FIRMWARE_28_ONLY_PRESETS and
// REGION_PRESET_ALLOWLIST_28 below (#5547).
export const MODEM_PRESET_OPTIONS: ModemPresetOption[] = [
  { value: 0, name: 'LONG_FAST', description: 'Long Range - Fast (Default)', params: 'BW: 250kHz, SF: 11, CR: 4/5' },
  { value: 1, name: 'LONG_SLOW', description: 'Long Range - Slow (Deprecated)', params: 'BW: 125kHz, SF: 12, CR: 4/8' },
  { value: 3, name: 'MEDIUM_SLOW', description: 'Medium Range - Slow', params: 'BW: 250kHz, SF: 10, CR: 4/5' },
  { value: 4, name: 'MEDIUM_FAST', description: 'Medium Range - Fast', params: 'BW: 250kHz, SF: 9, CR: 4/5' },
  { value: 5, name: 'SHORT_SLOW', description: 'Short Range - Slow', params: 'BW: 250kHz, SF: 8, CR: 4/5' },
  { value: 6, name: 'SHORT_FAST', description: 'Short Range - Fast', params: 'BW: 250kHz, SF: 7, CR: 4/5' },
  { value: 7, name: 'LONG_MODERATE', description: 'Long Range - Moderately Fast', params: 'BW: 125kHz, SF: 11, CR: 4/8' },
  { value: 8, name: 'SHORT_TURBO', description: 'Short Range - Turbo (Fastest, widest bandwidth)', params: 'BW: 500kHz, SF: 7, CR: 4/5' },
  // CR is 4/8, not 4/5 (#5546): the heavier FEC is why Long Turbo's link
  // budget beats Long Fast despite the doubled bandwidth.
  { value: 9, name: 'LONG_TURBO', description: 'Long Range - Turbo (Similar to LongFast)', params: 'BW: 500kHz, SF: 11, CR: 4/8' },
  { value: 10, name: 'LITE_FAST', description: 'Lite Fast - EU 866MHz SRD (similar to MEDIUM_FAST)', params: 'BW: 125kHz, SF: 9, CR: 4/5' },
  { value: 11, name: 'LITE_SLOW', description: 'Lite Slow - EU 866MHz SRD (similar to LONG_FAST)', params: 'BW: 125kHz, SF: 10, CR: 4/5' },
  { value: 12, name: 'NARROW_FAST', description: 'Narrow Fast - EU 868MHz Narrow / amateur 70cm & 1.25m', params: 'BW: 62.5kHz, SF: 7, CR: 4/6' },
  { value: 13, name: 'NARROW_SLOW', description: 'Narrow Slow - EU 868MHz Narrow / amateur 70cm & 1.25m', params: 'BW: 62.5kHz, SF: 8, CR: 4/6' },
  { value: 14, name: 'TINY_FAST', description: 'Tiny Fast - amateur 2m (15.6 kHz)', params: 'BW: 15.6kHz, SF: 7, CR: 4/5' },
  { value: 15, name: 'TINY_SLOW', description: 'Tiny Slow - amateur 2m (15.6 kHz)', params: 'BW: 15.6kHz, SF: 8, CR: 4/6' },
  { value: 16, name: 'MEDIUM_TURBO', description: 'Medium Range - Turbo (500 kHz, faster than Medium Fast)', params: 'BW: 500kHz, SF: 9, CR: 4/5' }
];

export const REGION_OPTIONS: RegionOption[] = [
  { value: 0, label: 'UNSET - Region not set' },
  { value: 1, label: 'US - United States' },
  { value: 2, label: 'EU_433 - European Union 433MHz' },
  { value: 3, label: 'EU_868 - European Union 868MHz' },
  { value: 4, label: 'CN - China' },
  { value: 5, label: 'JP - Japan' },
  { value: 6, label: 'ANZ - Australia / Brazil / New Zealand 915MHz' },
  { value: 7, label: 'KR - Korea' },
  { value: 8, label: 'TW - Taiwan' },
  { value: 9, label: 'RU - Russia' },
  { value: 10, label: 'IN - India' },
  { value: 11, label: 'NZ_865 - New Zealand 865MHz' },
  { value: 12, label: 'TH - Thailand' },
  { value: 13, label: 'LORA_24 - WLAN Band' },
  { value: 14, label: 'UA_433 - Ukraine 433MHz' },
  // Deprecated upstream in the 2.8 protobufs (`UA_868 = 15 [deprecated = true]`).
  // Kept selectable so existing devices still round-trip, but labelled so nobody
  // picks it for a new deployment.
  { value: 15, label: 'UA_868 - Ukraine 868MHz (deprecated)' },
  { value: 16, label: 'MY_433 - Malaysia 433MHz' },
  { value: 17, label: 'MY_919 - Malaysia 919MHz' },
  { value: 18, label: 'SG_923 - Singapore' },
  { value: 19, label: 'PH_433 - Philippines 433MHz' },
  { value: 20, label: 'PH_868 - Philippines 868MHz' },
  { value: 21, label: 'PH_915 - Philippines 915MHz' },
  { value: 22, label: 'ANZ_433 - Australia / New Zealand 433MHz' },
  { value: 23, label: 'KZ_433 - Kazakhstan 433MHz' },
  { value: 24, label: 'KZ_863 - Kazakhstan 863MHz' },
  { value: 25, label: 'NP_865 - Nepal 865MHz' },
  { value: 26, label: 'BR_902 - Brazil 902MHz' },
  { value: 27, label: 'ITU1_2M - ITU Region 1 Amateur 2m (144-146 MHz)' },
  { value: 28, label: 'ITU2_2M - ITU Region 2 Amateur 2m (144-148 MHz)' },
  { value: 29, label: 'EU_866 - European Union 866MHz SRD' },
  { value: 30, label: 'EU_874 - European Union 874MHz SRD' },
  { value: 31, label: 'EU_917 - European Union 917MHz SRD' },
  { value: 32, label: 'EU_N_868 - European Union 868MHz Narrow' },
  { value: 33, label: 'ITU3_2M - ITU Region 3 Amateur 2m (144-148 MHz)' },
  { value: 34, label: 'ITU1_70CM - ITU Region 1 Amateur 70cm (430-440 MHz)' },
  { value: 35, label: 'ITU2_70CM - ITU Region 2 Amateur 70cm (420-450 MHz, check local law)' },
  { value: 36, label: 'ITU3_70CM - ITU Region 3 Amateur 70cm (430-450 MHz, check local law)' },
  { value: 37, label: 'ITU2_125CM - ITU Region 2 Amateur 1.25m (220-225 MHz, check local law)' }
];

// Licensed amateur-radio LoRa regions.
//
// The ITU amateur-radio RegionCode entries map onto the 2m amateur band
// (144-148 MHz), which is licensed spectrum in every ITU region. Operating a
// Meshtastic node on one of these regions legally requires a valid amateur
// radio license, and the operator is responsible for complying with local
// band-plan and identification rules. The LoRa config UI surfaces a warning
// when one of these regions is selected.
//
// Values mirror Config.LoRaConfig.RegionCode (meshtastic/protobufs config.proto):
//   27 = ITU1_2M     (ITU Region 1 amateur 2m,    144-146 MHz)
//   28 = ITU2_2M     (ITU Region 2 amateur 2m,    144-148 MHz)
//   33 = ITU3_2M     (ITU Region 3 amateur 2m,    144-148 MHz)
//   34 = ITU1_70CM   (ITU Region 1 amateur 70cm,  430-440 MHz)
//   35 = ITU2_70CM   (ITU Region 2 amateur 70cm,  420-450 MHz)
//   36 = ITU3_70CM   (ITU Region 3 amateur 70cm,  430-450 MHz)
//   37 = ITU2_125CM  (ITU Region 2 amateur 1.25m, 220-225 MHz)
//
// This block previously listed `28 = ITU23_2M (ITU Region 2/3)`, a name the
// protobuf does not define and which merged two distinct codes. A comment
// claiming to mirror the protobuf while stating something else is worse than
// no comment: it is exactly what would reassure someone checking whether the
// mapping was complete. It was not — see REGION_MAP's own note.
//
// NOTE (issue #3924 Part 1, #5547 — preset legality filtering): see the
// "Region -> modem-preset legality" block below. Firmware 2.8 also sends a
// region -> preset map on the wire (`FromRadio.region_presets`,
// `LoRaRegionPresetMap` in mesh.proto); MeshMonitor does not consume it yet and
// mirrors the firmware tables instead.
export const AMATEUR_RADIO_REGIONS: Record<number, string> = {
  27: 'ITU1_2M',
  // Upstream names 28 ITU2_2M and 33 ITU3_2M separately; the old combined
  // `ITU23_2M` spelling was MeshMonitor's own and matched neither.
  28: 'ITU2_2M',
  33: 'ITU3_2M',
  34: 'ITU1_70CM',
  35: 'ITU2_70CM',
  36: 'ITU3_70CM',
  37: 'ITU2_125CM'
};

/**
 * Returns true when the given RegionCode value corresponds to a licensed
 * amateur-radio band (an ITU 2m region). Used to surface a compliance warning
 * in the LoRa configuration UI.
 */
export function isAmateurRadioRegion(region: number | null | undefined): boolean {
  if (region === null || region === undefined) {
    return false;
  }
  return Object.prototype.hasOwnProperty.call(AMATEUR_RADIO_REGIONS, region);
}

// --- Region -> modem-preset legality (issue #3924 Part 1, #5547) ---
//
// Mirrors the Meshtastic firmware so the modem-preset picker only offers
// presets the connected radio will accept for the selected region. A preset the
// firmware rejects is not refused — it is silently rewritten to the region's
// default preset, so offering an illegal one means the radio quietly ends up on
// something the user did not pick.
//
// Two firmware generations, two rules:
//
//   * Firmware < 2.8 has no per-region preset lists. A preset is legal iff one
//     channel of its bandwidth fits in the region's band:
//     `(freqEnd - freqStart) >= presetBandwidthKHz / 1000`. In practice only
//     EU_868 (0.25 MHz) filters anything: it rejects the 500 kHz presets. The
//     2.8-only presets (FIRMWARE_28_ONLY_PRESETS) do not exist there at all —
//     firmware falls through to LONG_FAST's parameters — so they are hidden.
//
//   * Firmware 2.8+ binds each region to a RegionProfile with an explicit
//     preset list (`PRESETS_STD`, `PRESETS_EU_868`, `PRESETS_LITE`,
//     `PRESETS_NARROW`, `PRESETS_TINY` in RadioInterface.cpp). That list is
//     REGION_PRESET_ALLOWLIST_28 below. The bandwidth fit check still applies.
//
// An unknown firmware version (not yet reported) uses the 2.8 rule. That is
// strictly correct on 2.8, and on older firmware it only hides presets that
// firmware cannot run anyway (the 2.8-only presets are region-locked to the
// 2.8-only regions).
//
// Firmware sources (github.com/meshtastic/firmware, verified against tags
// v2.8.0.47db0e3 / v2.8.1.8e6a88d and `develop` on 2026-10-03):
//   - src/mesh/RadioInterface.cpp  PRESETS_* lists, PROFILE_* and regions[] (RDEF).
//   - src/mesh/MeshRadio.h         modemPresetToParams(): preset -> BW/SF/CR.
//   - checkOrClampConfigLora(): the span check and the preset clamp.

interface RegionFreqInfo {
  /** Band start in MHz (RadioInterface.cpp regions[] freqStart). */
  start: number;
  /** Band end in MHz (RadioInterface.cpp regions[] freqEnd). */
  end: number;
  /** True for the 2.4 GHz wide-LoRa band (LORA_24), which uses wider bandwidths. */
  wideLora?: boolean;
}

// RegionCode value -> frequency band. Values transcribed from firmware master.
const REGION_FREQ_INFO: Record<number, RegionFreqInfo> = {
  0: { start: 902.0, end: 928.0 },      // UNSET (defaults to US band)
  1: { start: 902.0, end: 928.0 },      // US
  2: { start: 433.0, end: 434.0 },      // EU_433
  3: { start: 869.4, end: 869.65 },     // EU_868  (0.25 MHz — rejects 500 kHz presets)
  4: { start: 470.0, end: 510.0 },      // CN
  5: { start: 920.5, end: 923.5 },      // JP
  6: { start: 915.0, end: 928.0 },      // ANZ
  7: { start: 920.0, end: 923.0 },      // KR
  8: { start: 920.0, end: 925.0 },      // TW
  9: { start: 868.7, end: 869.2 },      // RU  (0.5 MHz — 500 kHz just fits)
  10: { start: 865.0, end: 867.0 },     // IN
  11: { start: 864.0, end: 868.0 },     // NZ_865
  12: { start: 920.0, end: 925.0 },     // TH
  13: { start: 2400.0, end: 2483.5, wideLora: true }, // LORA_24
  14: { start: 433.0, end: 434.7 },     // UA_433
  15: { start: 868.0, end: 868.6 },     // UA_868
  16: { start: 433.0, end: 435.0 },     // MY_433
  17: { start: 919.0, end: 924.0 },     // MY_919
  18: { start: 917.0, end: 925.0 },     // SG_923
  19: { start: 433.0, end: 434.7 },     // PH_433
  20: { start: 868.0, end: 869.4 },     // PH_868
  21: { start: 915.0, end: 918.0 },     // PH_915
  22: { start: 433.05, end: 434.79 },   // ANZ_433
  23: { start: 433.075, end: 434.775 }, // KZ_433
  24: { start: 863.0, end: 868.0 },     // KZ_863
  25: { start: 865.0, end: 868.0 },     // NP_865
  26: { start: 902.0, end: 907.5 }      // BR_902
};

// The modem-preset -> bandwidth table used to live here. It moved to
// `src/utils/loraFrequency.ts` so the SERVER can use it too: `src/components/**`
// is not in `tsconfig.server.json`'s include set, so a server import from this
// file would compile but fail at runtime with ERR_MODULE_NOT_FOUND (#4655).
// Re-exported here so this module's existing public API is unchanged.
export { getPresetBandwidthKHz };

/** `Config.LoRaConfig.tx_power` max_value in the protobufs. */
export const TX_POWER_MAX_DBM = 36;

// RegionCode value -> transmit power limit in dBm: the `power_limit` argument of
// each RDEF(...) in firmware develop src/mesh/RadioInterface.cpp (2026-12-29).
// Regions firmware no longer defines (UA_868, EU_874, EU_917) are left out.
const REGION_POWER_LIMIT_DBM: Record<number, number> = {
  1: 30,  // US
  2: 10,  // EU_433
  3: 27,  // EU_868
  4: 19,  // CN
  5: 13,  // JP
  6: 30,  // ANZ
  7: 23,  // KR
  8: 27,  // TW
  9: 20,  // RU
  10: 30, // IN
  11: 36, // NZ_865
  12: 27, // TH
  13: 10, // LORA_24
  14: 10, // UA_433
  16: 20, // MY_433
  17: 27, // MY_919
  18: 20, // SG_923
  19: 10, // PH_433
  20: 14, // PH_868
  21: 24, // PH_915
  22: 14, // ANZ_433
  23: 10, // KZ_433
  24: 30, // KZ_863
  25: 30, // NP_865
  26: 30, // BR_902
  27: 30, // ITU1_2M
  28: 30, // ITU2_2M
  29: 27, // EU_866
  32: 27, // EU_N_868
  33: 30, // ITU3_2M
  34: 30, // ITU1_70CM
  35: 30, // ITU2_70CM
  36: 30, // ITU3_70CM
  37: 30, // ITU2_125CM
};

/** The region's transmit power limit in dBm, or null when it is not known. */
export function regionPowerLimitDbm(region: number): number | null {
  return REGION_POWER_LIMIT_DBM[region] ?? null;
}

/** The highest value to accept: firmware skips the region limit for a licensed node. */
export function maxTxPowerDbm(region: number, isLicensed: boolean): number {
  return isLicensed ? TX_POWER_MAX_DBM : regionPowerLimitDbm(region) ?? TX_POWER_MAX_DBM;
}

/**
 * Representative frequency for a region, in Hz — the centre of its band.
 *
 * Path loss varies with frequency, so a coverage prediction (#4727) needs one.
 * The centre is used rather than either edge because a mesh's actual channel
 * sits somewhere inside the band and the endpoints would bias every estimate
 * in the same direction. Across these bands the choice moves free-space loss
 * by well under a dB, which is far below the model's own error.
 *
 * Returns null for a region with no known band, so callers fall back to their
 * own default rather than silently predicting on a fabricated frequency.
 */
export function regionCenterFrequencyHz(region: number | null | undefined): number | null {
  if (region == null) return null;
  const info = REGION_FREQ_INFO[region];
  if (!info) return null;
  return ((info.start + info.end) / 2) * 1_000_000;
}

/**
 * Modem presets that only exist in firmware 2.8+. Older firmware has no case
 * for them in `modemPresetToParams()` and runs LONG_FAST's parameters instead,
 * so pushing one to a 2.7 radio silently lands it on the wrong modem settings.
 * MEDIUM_TURBO is here too: v2.7.26 lacks it.
 */
export const FIRMWARE_28_ONLY_PRESETS: ReadonlySet<number> = new Set([10, 11, 12, 13, 14, 15, 16]);

const PRESETS_STD = [0, 1, 3, 4, 5, 6, 7, 8, 9, 16];
const PRESETS_EU_868 = [0, 1, 3, 4, 5, 6, 7];
const PRESETS_LITE = [10, 11];
const PRESETS_NARROW = [12, 13];
const PRESETS_TINY = [14, 15];

/**
 * Firmware 2.8 RegionCode -> legal ModemPreset values, copied from the
 * `RegionProfile` each `RDEF` row in RadioInterface.cpp points at.
 *
 * Regions absent here (UNSET, the deprecated UA_868, and EU_874 / EU_917 which
 * firmware does not define) resolve to firmware's UNSET entry, whose
 * `supportsPreset()` accepts any known preset — so they are unconstrained.
 *
 * EU_868 / EU_866 / EU_N_868 note: firmware advertises the union of the three
 * lists to its own apps and, when a preset owned by a sibling is chosen, swaps
 * the REGION to that sibling. MeshMonitor deliberately offers only each
 * region's own list, so picking a preset can never change the region behind
 * the user's back; to use LITE_* choose EU_866, for NARROW_* choose EU_N_868.
 */
export const REGION_PRESET_ALLOWLIST_28: Readonly<Record<number, readonly number[]>> = {
  1: PRESETS_STD,      // US
  2: PRESETS_STD,      // EU_433
  3: PRESETS_EU_868,   // EU_868 (PROFILE_EU868: no 500 kHz presets)
  4: PRESETS_STD,      // CN
  5: PRESETS_STD,      // JP
  6: PRESETS_STD,      // ANZ
  7: PRESETS_STD,      // KR
  8: PRESETS_STD,      // TW
  9: PRESETS_STD,      // RU
  10: PRESETS_STD,     // IN
  11: PRESETS_STD,     // NZ_865
  12: PRESETS_STD,     // TH
  13: PRESETS_STD,     // LORA_24
  14: PRESETS_STD,     // UA_433
  16: PRESETS_STD,     // MY_433
  17: PRESETS_STD,     // MY_919
  18: PRESETS_STD,     // SG_923
  19: PRESETS_STD,     // PH_433
  20: PRESETS_STD,     // PH_868
  21: PRESETS_STD,     // PH_915
  22: PRESETS_STD,     // ANZ_433
  23: PRESETS_STD,     // KZ_433
  24: PRESETS_STD,     // KZ_863
  25: PRESETS_STD,     // NP_865
  26: PRESETS_STD,     // BR_902
  27: PRESETS_TINY,    // ITU1_2M   (PROFILE_HAM_20KHZ)
  28: PRESETS_TINY,    // ITU2_2M   (PROFILE_HAM_20KHZ)
  29: PRESETS_LITE,    // EU_866    (PROFILE_LITE)
  32: PRESETS_NARROW,  // EU_N_868  (PROFILE_NARROW)
  33: PRESETS_TINY,    // ITU3_2M   (PROFILE_HAM_20KHZ)
  34: PRESETS_NARROW,  // ITU1_70CM (PROFILE_HAM_100KHZ)
  35: PRESETS_NARROW,  // ITU2_70CM (PROFILE_HAM_100KHZ)
  36: PRESETS_NARROW,  // ITU3_70CM (PROFILE_HAM_100KHZ)
  37: PRESETS_NARROW,  // ITU2_125CM (PROFILE_HAM_100KHZ)
};

type FirmwareGeneration = 'pre28' | 'fw28';

/** Unknown/unparseable versions use the 2.8 rule — see the block comment above. */
function firmwareGeneration(firmwareVersion: string | null | undefined): FirmwareGeneration {
  const parsed = parseFirmwareVersion(firmwareVersion);
  if (parsed && !isParsedFirmwareAtLeast(parsed, 2, 8, 0)) return 'pre28';
  return 'fw28';
}

/** Why a (region, preset) pair is not offered, or null when it is legal. */
export type PresetIllegalReason = 'firmware' | 'region' | 'bandwidth';

/**
 * Reason `preset` is not legal for `region` on firmware `firmwareVersion`, or
 * null when it is. A null/undefined region is unconstrained.
 */
export function getPresetIllegalReason(
  region: number | null | undefined,
  preset: number,
  firmwareVersion?: string | null
): PresetIllegalReason | null {
  const generation = firmwareGeneration(firmwareVersion);
  if (generation === 'pre28' && FIRMWARE_28_ONLY_PRESETS.has(preset)) {
    return 'firmware';
  }
  if (region === null || region === undefined) {
    return null;
  }
  if (generation === 'fw28') {
    const allowed = REGION_PRESET_ALLOWLIST_28[region];
    if (allowed && !allowed.includes(preset)) return 'region';
  }
  const info = REGION_FREQ_INFO[region];
  if (!info) {
    return null; // no authoritative bounds -> no span check
  }
  const spanMHz = info.end - info.start;
  const bandwidthMHz = getPresetBandwidthKHz(preset, !!info.wideLora) / 1000;
  // Small epsilon so IEEE-754 subtraction (e.g. 869.2 - 868.7) doesn't
  // mis-exclude a preset whose bandwidth lands exactly on the region span.
  return spanMHz >= bandwidthMHz - 1e-9 ? null : 'bandwidth';
}

/**
 * True if `preset` is legal for `region` on the given firmware. See the block
 * comment above for the two firmware rules. `firmwareVersion` omitted or
 * unknown applies the firmware 2.8 rule.
 */
export function isPresetLegalForRegion(
  region: number | null | undefined,
  preset: number,
  firmwareVersion?: string | null
): boolean {
  return getPresetIllegalReason(region, preset, firmwareVersion) === null;
}

// --- Region -> regulator compliance guidance (issue #5103) ---
//
// This is NOT the same question as `isPresetLegalForRegion` above. That one
// mirrors the firmware's fit-check: "does this preset's bandwidth physically
// fit inside the region's frequency span?" A combination can pass that check
// and still be **non-compliant with the region's regulator** — the case the
// official Meshtastic clients now warn about for Long Fast in the US.
//
// US: FCC §15.247(a)(2) permits digital modulation in 902-928 MHz only when the
// 6 dB bandwidth is at least 500 kHz. Long Fast is 250 kHz, so it clears the
// 26 MHz band span by a mile and is still outside the rule; Long Turbo (500 kHz)
// is the compliant equivalent, which is why the mobile app recommends it.
//
// As with the legality table, no protobuf field carries any of this — it is
// client-side guidance. Coverage is deliberately thin and **default-open**: a
// region with no entry produces no warning at all. Add an entry only where the
// regulator guidance is confirmed, or where the upstream apps already flag it.

export interface RegionComplianceRule {
  /** Regulator's minimum occupied bandwidth, in kHz. */
  minBandwidthKHz: number;
  /** Preset to suggest instead — must itself satisfy the rule. */
  recommendedPreset: number;
  /** Why the rule exists, in one clause, for the user-facing warning. */
  rationale: string;
}

export const REGION_COMPLIANCE_RULES: Record<number, RegionComplianceRule> = {
  1: {
    minBandwidthKHz: 500,
    recommendedPreset: 9, // LONG_TURBO
    rationale: 'FCC §15.247 allows digital modulation in the 902-928 MHz band only at 500 kHz of bandwidth or more',
  },
};

export interface RegionComplianceWarning {
  /** Bandwidth the offered preset actually uses, in kHz. */
  bandwidthKHz: number;
  /** Regulator minimum this fails. */
  minBandwidthKHz: number;
  rationale: string;
  /** Protobuf name of the suggested preset, e.g. `LONG_TURBO`. */
  recommendedPresetName: string;
}

/**
 * Regulator-compliance check for a (region, preset) pair.
 *
 * Returns null — no warning — for an unknown region, a region with no rule, a
 * null region or preset, or a preset that satisfies the rule. Never throws and
 * never blocks anything: this is advisory only.
 */
export function getRegionComplianceWarning(
  region: number | null | undefined,
  preset: number | null | undefined
): RegionComplianceWarning | null {
  if (region == null || preset == null) return null;
  const rule = REGION_COMPLIANCE_RULES[region];
  if (!rule) return null;
  const info = REGION_FREQ_INFO[region];
  const bandwidthKHz = getPresetBandwidthKHz(preset, !!info?.wideLora);
  if (bandwidthKHz >= rule.minBandwidthKHz) return null;
  const recommended = MODEM_PRESET_OPTIONS.find((o) => o.value === rule.recommendedPreset);
  return {
    bandwidthKHz,
    minBandwidthKHz: rule.minBandwidthKHz,
    rationale: rule.rationale,
    recommendedPresetName: recommended?.name ?? `preset ${rule.recommendedPreset}`,
  };
}

/**
 * Returns the subset of MODEM_PRESET_OPTIONS that are legal for `region` on
 * firmware `firmwareVersion`. `currentPreset`, when supplied, is always
 * retained even if it is illegal, so the picker still reflects a device's
 * actual setting instead of rendering blank or appearing to change it — pair
 * it with getPresetIllegalReason() to warn. Preserves MODEM_PRESET_OPTIONS
 * ordering.
 */
export function getLegalPresetOptions(
  region: number | null | undefined,
  currentPreset?: number,
  firmwareVersion?: string | null
): ModemPresetOption[] {
  return MODEM_PRESET_OPTIONS.filter(
    option =>
      isPresetLegalForRegion(region, option.value, firmwareVersion) || option.value === currentPreset
  );
}

// --- Custom-parameter recipes (#5548) ---
//
// Named BW/SF/CR combinations a user can load into the custom-parameters
// fields (use_preset = false). They are NOT modem presets: nothing here is a
// wire enum value, and the radio still receives explicit bandwidth /
// spread_factor / coding_rate. A recipe never touches the frequency slot,
// override frequency or region.

export interface LoRaCustomRecipe {
  /** Stable id for the select's value. */
  id: string;
  /** Display name. */
  name: string;
  /** Bandwidth in kHz. Also the wire value, since every recipe uses an integer bandwidth. */
  bandwidthKHz: number;
  spreadFactor: number;
  /** Coding-rate denominator (4/N), the wire value. */
  codingRate: number;
}

export const LORA_CUSTOM_RECIPES: readonly LoRaCustomRecipe[] = [
  // Community profile from meshtastic/firmware#8214 (closed unmerged): Long
  // Moderate's SF/CR at Long Turbo's 500 kHz.
  { id: 'long-mod-turbo', name: 'LongModTurbo', bandwidthKHz: 500, spreadFactor: 11, codingRate: 8 },
];

/** Why a recipe cannot be loaded for a region, or null when it can. */
export type RecipeIllegalReason = 'region' | 'bandwidth';

/**
 * Whether a custom recipe's bandwidth is usable in `region`.
 *
 * Two checks, mirroring the preset rules above:
 *   - 'bandwidth': one channel of the recipe's bandwidth must fit in the
 *     region's band, which is firmware's own custom-bandwidth span check
 *     (EU_868's 0.25 MHz rejects 500 kHz).
 *   - 'region' (firmware 2.8 rule, also used when the version is unknown): the
 *     recipe may not be wider than the widest official preset the region
 *     allows. Firmware would accept a 500 kHz custom setting on EU_866 or a
 *     2m amateur band if it fits, but the region's preset list is the best
 *     signal we have of what the band plan permits, so stay inside it.
 */
export function getRecipeIllegalReason(
  region: number | null | undefined,
  recipe: LoRaCustomRecipe,
  firmwareVersion?: string | null
): RecipeIllegalReason | null {
  if (region === null || region === undefined) return null;
  const info = REGION_FREQ_INFO[region];
  const wideLora = !!info?.wideLora;
  if (firmwareGeneration(firmwareVersion) === 'fw28') {
    const allowed = REGION_PRESET_ALLOWLIST_28[region];
    if (allowed) {
      const widestKHz = Math.max(...allowed.map((p) => getPresetBandwidthKHz(p, wideLora)));
      if (recipe.bandwidthKHz > widestKHz + 1e-9) return 'region';
    }
  }
  if (info) {
    const spanMHz = info.end - info.start;
    if (spanMHz < recipe.bandwidthKHz / 1000 - 1e-9) return 'bandwidth';
  }
  return null;
}

// Config.LoRaConfig.FEM_LNA_Mode (firmware >= v2.7.20, meshtastic/firmware#9809).
// Value 0 (DISABLED) is the proto3 zero/default and a real selectable mode.
export const FEM_LNA_MODE_OPTIONS: RegionOption[] = [
  { value: 0, label: 'DISABLED - FEM LNA present but disabled' },
  { value: 1, label: 'ENABLED - FEM LNA present and enabled' },
  { value: 2, label: 'NOT_PRESENT - No FEM LNA on this device' },
  // protobufs#1175 / firmware#12380: the firmware picks the LNA state from the
  // measured noise floor. Default on new installs of boards with a switchable LNA.
  { value: 3, label: 'AUTO - Firmware switches the FEM LNA by noise floor' }
];

/**
 * The FEM LNA dropdown's options for a node's current value. A value newer than
 * this list (a future enum entry) gets its own "Unknown (N)" option, so the
 * select shows it and a save sends it back unchanged instead of the first
 * option the browser would otherwise display (#6452).
 */
export function femLnaModeOptionsFor(current: number): RegionOption[] {
  if (FEM_LNA_MODE_OPTIONS.some((o) => o.value === current)) return FEM_LNA_MODE_OPTIONS;
  return [...FEM_LNA_MODE_OPTIONS, { value: current, label: `Unknown (${current}) - keep the node's current value` }];
}

// Mapping from string role names to numeric values
export const ROLE_MAP: Record<string, number> = {
  'CLIENT': 0,
  'CLIENT_MUTE': 1,
  'ROUTER': 2,
  'TRACKER': 5,
  'SENSOR': 6,
  'TAK': 7,
  'CLIENT_HIDDEN': 8,
  'LOST_AND_FOUND': 9,
  'TAK_TRACKER': 10,
  'ROUTER_LATE': 11,
  'CLIENT_BASE': 12
};

// Mapping from string modem preset names to numeric values
export const PRESET_MAP: Record<string, number> = {
  'LONG_FAST': 0,
  'LONG_SLOW': 1,
  'MEDIUM_SLOW': 3,
  'MEDIUM_FAST': 4,
  'SHORT_SLOW': 5,
  'SHORT_FAST': 6,
  'LONG_MODERATE': 7,
  'SHORT_TURBO': 8,
  'LONG_TURBO': 9,
  'LITE_FAST': 10,
  'LITE_SLOW': 11,
  'NARROW_FAST': 12,
  'NARROW_SLOW': 13,
  'TINY_FAST': 14,
  'TINY_SLOW': 15,
  'MEDIUM_TURBO': 16,
  // Deprecated upstream and not offered in the picker, but a radio can still
  // report it. Mapped so it round-trips instead of failing resolution.
  'VERY_LONG_SLOW': 2
};

/**
 * Wire value of a modem preset as it arrives from `/api/config`, which carries
 * either the enum number or (via protobufjs `toJSON`) the enum NAME.
 *
 * Returns `null` for a name MeshMonitor does not recognise. Callers MUST NOT
 * coerce that to 0: `setLoRaConfig` is a whole-struct replace, so an unknown
 * preset silently read as LONG_FAST would be pushed back to the radio on the
 * next unrelated LoRa save (#5547 — TINY_FAST did exactly this).
 */
export function resolveModemPresetValue(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    return Object.prototype.hasOwnProperty.call(PRESET_MAP, trimmed) ? PRESET_MAP[trimmed] : null;
  }
  return null;
}

/**
 * Sentinel held in UI state when the radio reports a preset this build cannot
 * name. Never a wire value — the LoRa save path refuses to send it.
 */
export const UNKNOWN_MODEM_PRESET = -1;

// Mapping from string region names to numeric values
/**
 * Firmware-reported region NAME -> numeric RegionCode.
 *
 * Load-bearing and destructive when incomplete. `ConfigurationTab` resolves a
 * string-valued region with `REGION_MAP[name] || 0`, so an unknown name becomes
 * UNSET(0) — and that value is then included in the `setLoRaConfig` payload,
 * which is a whole-struct replace. A user on an unmapped region who saved any
 * unrelated LoRa setting would have written UNSET back to their radio, taking
 * it off its band. That was the case for every amateur 2m/70cm/1.25m region
 * until this was completed.
 *
 * Must therefore stay in step with `RegionCode` in `meshtastic/config.proto`.
 * `regionCodeMapping.test.ts` fails if the protobuf gains a name this lacks.
 */
export const REGION_MAP: Record<string, number> = {
  'UNSET': 0, 'US': 1, 'EU_433': 2, 'EU_868': 3, 'CN': 4, 'JP': 5,
  'ANZ': 6, 'KR': 7, 'TW': 8, 'RU': 9, 'IN': 10, 'NZ_865': 11,
  'TH': 12, 'LORA_24': 13, 'UA_433': 14, 'UA_868': 15,
  'MY_433': 16, 'MY_919': 17, 'SG_923': 18, 'PH_433': 19,
  'PH_868': 20, 'PH_915': 21, 'ANZ_433': 22, 'KZ_433': 23,
  'KZ_863': 24, 'NP_865': 25, 'BR_902': 26, 'ITU1_2M': 27,
  'ITU2_2M': 28, 'EU_866': 29, 'EU_874': 30, 'EU_917': 31,
  'EU_N_868': 32, 'ITU3_2M': 33, 'ITU1_70CM': 34, 'ITU2_70CM': 35,
  'ITU3_70CM': 36, 'ITU2_125CM': 37,
  // Legacy alias: MeshMonitor previously called value 28 `ITU23_2M`, conflating
  // ITU regions 2 and 3 — which are separate codes upstream (28 and 33). Kept
  // so any stored/exported config using the old spelling still resolves.
  'ITU23_2M': 28
};

// Timezone presets in POSIX TZ format
// Format: STDoffset[DST[offset][,start[/time],end[/time]]]
// See: https://www.gnu.org/software/libc/manual/html_node/TZ-Variable.html
export interface TimezonePreset {
  label: string;
  value: string;
  region: string;
}

export const TIMEZONE_PRESETS: TimezonePreset[] = [
  // Americas - North
  { label: 'Hawaii (HST)', value: 'HST10', region: 'Americas' },
  { label: 'Alaska (AKST/AKDT)', value: 'AKST9AKDT,M3.2.0,M11.1.0', region: 'Americas' },
  { label: 'Pacific (PST/PDT)', value: 'PST8PDT,M3.2.0,M11.1.0', region: 'Americas' },
  { label: 'Mountain (MST/MDT)', value: 'MST7MDT,M3.2.0,M11.1.0', region: 'Americas' },
  { label: 'Arizona (MST)', value: 'MST7', region: 'Americas' },
  { label: 'Central (CST/CDT)', value: 'CST6CDT,M3.2.0,M11.1.0', region: 'Americas' },
  { label: 'Eastern (EST/EDT)', value: 'EST5EDT,M3.2.0,M11.1.0', region: 'Americas' },
  { label: 'Atlantic (AST/ADT)', value: 'AST4ADT,M3.2.0,M11.1.0', region: 'Americas' },
  { label: 'Newfoundland (NST/NDT)', value: 'NST3:30NDT,M3.2.0,M11.1.0', region: 'Americas' },

  // Americas - Central & South
  { label: 'Mexico City (CST/CDT)', value: 'CST6CDT,M4.1.0,M10.5.0', region: 'Americas' },
  { label: 'Colombia (COT)', value: 'COT5', region: 'Americas' },
  { label: 'Peru (PET)', value: 'PET5', region: 'Americas' },
  { label: 'Chile (CLT/CLST)', value: 'CLT4CLST,M9.1.0,M4.1.0', region: 'Americas' },
  { label: 'Argentina (ART)', value: 'ART3', region: 'Americas' },
  { label: 'Brazil - Sao Paulo (BRT)', value: 'BRT3', region: 'Americas' },

  // Europe
  { label: 'UK/Ireland (GMT/BST)', value: 'GMT0BST,M3.5.0/1,M10.5.0', region: 'Europe' },
  { label: 'Western Europe (WET/WEST)', value: 'WET0WEST,M3.5.0/1,M10.5.0', region: 'Europe' },
  { label: 'Central Europe (CET/CEST)', value: 'CET-1CEST,M3.5.0,M10.5.0/3', region: 'Europe' },
  { label: 'Eastern Europe (EET/EEST)', value: 'EET-2EEST,M3.5.0/3,M10.5.0/4', region: 'Europe' },
  { label: 'Moscow (MSK)', value: 'MSK-3', region: 'Europe' },
  { label: 'Turkey (TRT)', value: 'TRT-3', region: 'Europe' },

  // Africa
  { label: 'West Africa (WAT)', value: 'WAT-1', region: 'Africa' },
  { label: 'Central Africa (CAT)', value: 'CAT-2', region: 'Africa' },
  { label: 'East Africa (EAT)', value: 'EAT-3', region: 'Africa' },
  { label: 'South Africa (SAST)', value: 'SAST-2', region: 'Africa' },

  // Asia
  { label: 'Gulf/Dubai (GST)', value: 'GST-4', region: 'Asia' },
  { label: 'Pakistan (PKT)', value: 'PKT-5', region: 'Asia' },
  { label: 'India (IST)', value: 'IST-5:30', region: 'Asia' },
  { label: 'Nepal (NPT)', value: 'NPT-5:45', region: 'Asia' },
  { label: 'Bangladesh (BST)', value: 'BST-6', region: 'Asia' },
  { label: 'Thailand/Vietnam (ICT)', value: 'ICT-7', region: 'Asia' },
  { label: 'China/Hong Kong (CST)', value: 'CST-8', region: 'Asia' },
  { label: 'Singapore (SGT)', value: 'SGT-8', region: 'Asia' },
  { label: 'Philippines (PHT)', value: 'PHT-8', region: 'Asia' },
  { label: 'Japan (JST)', value: 'JST-9', region: 'Asia' },
  { label: 'Korea (KST)', value: 'KST-9', region: 'Asia' },

  // Oceania
  { label: 'Western Australia (AWST)', value: 'AWST-8', region: 'Oceania' },
  { label: 'Central Australia (ACST/ACDT)', value: 'ACST-9:30ACDT,M10.1.0,M4.1.0/3', region: 'Oceania' },
  { label: 'Eastern Australia (AEST/AEDT)', value: 'AEST-10AEDT,M10.1.0,M4.1.0/3', region: 'Oceania' },
  { label: 'Queensland (AEST)', value: 'AEST-10', region: 'Oceania' },
  { label: 'New Zealand (NZST/NZDT)', value: 'NZST-12NZDT,M9.5.0,M4.1.0/3', region: 'Oceania' },

  // UTC/GMT
  { label: 'UTC (Coordinated Universal Time)', value: 'UTC0', region: 'UTC' },
];

// Rebroadcast mode options from protobufs
export interface RebroadcastModeOption {
  value: number;
  name: string;
  description: string;
}

// Descriptions follow firmware runtime behavior, not the stale protobuf comments (#5779).
// Verified against meshtastic/firmware 6d41e279: RoutingModule.cpp, Router.cpp, AdminModule.cpp.
export const REBROADCAST_MODE_OPTIONS: RebroadcastModeOption[] = [
  { value: 0, name: 'ALL', description: 'Default. Rebroadcasts any observed packet, including encrypted packets from meshes with matching LoRa params.' },
  { value: 1, name: 'ALL_SKIP_DECODING', description: 'Historically meant to skip decoding before rebroadcasting; current firmware treats this mode as ALL.' },
  { value: 2, name: 'LOCAL_ONLY', description: 'Rebroadcasts packets on this node\'s primary/secondary channels, with no additional hop-count filter. Also permits PKI DMs when the sender or recipient is known in NodeDB.' },
  { value: 3, name: 'KNOWN_ONLY', description: 'Like LOCAL_ONLY, and also drops packets whose sender is not already in this node\'s NodeDB.' },
  { value: 4, name: 'NONE', description: 'Never rebroadcast any packet. Not permitted on ROUTER or ROUTER_LATE roles (firmware rewrites to ALL).' },
  { value: 5, name: 'CORE_PORTNUMS_ONLY', description: 'Filters decoded packets to standard portnums: Text (including compressed), Position, NodeInfo, Routing, Telemetry, Admin, Alert, KeyVerification, Waypoint, StoreForward (including ++), and Traceroute. Drops TAK, RangeTest, PaxCounter, etc.' }
];

// Buzzer mode options from protobufs
export interface BuzzerModeOption {
  value: number;
  name: string;
  description: string;
}

export const BUZZER_MODE_OPTIONS: BuzzerModeOption[] = [
  { value: 0, name: 'ALL_ENABLED', description: 'All buzzer sounds enabled.' },
  { value: 1, name: 'DISABLED', description: 'All buzzer sounds disabled.' },
  { value: 2, name: 'NOTIFICATIONS_ONLY', description: 'Buzzer only for notifications.' },
  { value: 3, name: 'SYSTEM_ONLY', description: 'Buzzer only for system sounds.' },
  { value: 4, name: 'DIRECT_MSG_ONLY', description: 'Buzzer only for direct messages.' }
];

// GPS mode options from protobufs
export interface GpsModeOption {
  value: number;
  name: string;
  description: string;
}

export const GPS_MODE_OPTIONS: GpsModeOption[] = [
  { value: 0, name: 'DISABLED', description: 'GPS is disabled.' },
  { value: 1, name: 'ENABLED', description: 'GPS is enabled.' },
  { value: 2, name: 'NOT_PRESENT', description: 'GPS is not present on this device.' }
];

// Position flags bitfield
export interface PositionFlag {
  value: number;
  name: string;
  description: string;
}

export const POSITION_FLAGS: PositionFlag[] = [
  { value: 1, name: 'ALTITUDE', description: 'Include altitude in position packets.' },
  { value: 2, name: 'ALTITUDE_MSL', description: 'Include altitude MSL (mean sea level).' },
  { value: 4, name: 'GEOIDAL_SEPARATION', description: 'Include geoidal separation.' },
  { value: 8, name: 'DOP', description: 'Include dilution of precision.' },
  { value: 16, name: 'HVDOP', description: 'Include horizontal/vertical DOP.' },
  { value: 32, name: 'SATINVIEW', description: 'Include satellites in view.' },
  { value: 64, name: 'SEQ_NO', description: 'Include sequence number.' },
  { value: 128, name: 'TIMESTAMP', description: 'Include timestamp.' },
  { value: 256, name: 'HEADING', description: 'Include heading.' },
  { value: 512, name: 'SPEED', description: 'Include speed.' }
];

// Module and device option lists, shared by the Configuration sections and the Workspace category pages.

// OLED type options from protobufs
export const OLED_TYPES = [
  { value: 0, label: 'AUTO' },
  { value: 1, label: 'SSD1306' },
  { value: 2, label: 'SH1106' },
  { value: 3, label: 'SH1107' },
  { value: 4, label: 'SH1107_128_128' },
];

// Display mode options from protobufs
export const DISPLAY_MODES = [
  { value: 0, label: 'DEFAULT' },
  { value: 1, label: 'TWOCOLOR' },
  { value: 2, label: 'INVERTED' },
  { value: 3, label: 'COLOR' },
];

// Units options from protobufs
export const UNITS_OPTIONS = [
  { value: 0, label: 'METRIC' },
  { value: 1, label: 'IMPERIAL' },
];

// Compass orientation options (0-7)
export const COMPASS_ORIENTATION_OPTIONS = [
  { value: 0, label: '0 degrees' },
  { value: 1, label: '90 degrees CW' },
  { value: 2, label: '180 degrees' },
  { value: 3, label: '270 degrees CW' },
  { value: 4, label: '0 degrees (inverted)' },
  { value: 5, label: '90 degrees CW (inverted)' },
  { value: 6, label: '180 degrees (inverted)' },
  { value: 7, label: '270 degrees CW (inverted)' },
];

// Address mode options from protobufs
export const ADDRESS_MODE_OPTIONS = [
  { value: 0, label: 'DHCP' },
  { value: 1, label: 'STATIC' },
];

// Config.NetworkConfig.ProtocolFlags — currently defines only the UDP_BROADCAST bit
export const UDP_BROADCAST_FLAG = 0x0001;

// Input event character options matching protobuf enum
export const INPUT_EVENT_OPTIONS = [
  { value: 0, name: 'NONE' },
  { value: 17, name: 'UP' },
  { value: 18, name: 'DOWN' },
  { value: 19, name: 'LEFT' },
  { value: 20, name: 'RIGHT' },
  { value: 10, name: 'SELECT' },
  { value: 27, name: 'BACK' },
  { value: 24, name: 'CANCEL' }
];

// Audio bitrate options matching protobuf enum
export const AUDIO_BAUD_OPTIONS = [
  { value: 0, name: 'CODEC2_DEFAULT', description: 'Default codec setting' },
  { value: 1, name: 'CODEC2_3200', description: '3200 bps' },
  { value: 2, name: 'CODEC2_2400', description: '2400 bps' },
  { value: 3, name: 'CODEC2_1600', description: '1600 bps' },
  { value: 4, name: 'CODEC2_1400', description: '1400 bps' },
  { value: 5, name: 'CODEC2_1300', description: '1300 bps' },
  { value: 6, name: 'CODEC2_1200', description: '1200 bps' },
  { value: 7, name: 'CODEC2_700', description: '700 bps' },
  { value: 8, name: 'CODEC2_700B', description: '700B bps' }
];

// Trigger type options matching protobuf enum
export const TRIGGER_TYPE_OPTIONS = [
  { value: 0, name: 'LOGIC_LOW', description: 'Trigger when pin goes low' },
  { value: 1, name: 'LOGIC_HIGH', description: 'Trigger when pin goes high' },
  { value: 2, name: 'FALLING_EDGE', description: 'Trigger on falling edge' },
  { value: 3, name: 'RISING_EDGE', description: 'Trigger on rising edge' },
  { value: 4, name: 'EITHER_EDGE_ACTIVE_LOW', description: 'Either edge, active low' },
  { value: 5, name: 'EITHER_EDGE_ACTIVE_HIGH', description: 'Either edge, active high' }
];

// Serial baud rate options matching protobuf enum
export const SERIAL_BAUD_OPTIONS = [
  { value: 0, name: 'BAUD_DEFAULT', description: 'Default baud rate' },
  { value: 1, name: 'BAUD_110', description: '110 bps' },
  { value: 2, name: 'BAUD_300', description: '300 bps' },
  { value: 3, name: 'BAUD_600', description: '600 bps' },
  { value: 4, name: 'BAUD_1200', description: '1200 bps' },
  { value: 5, name: 'BAUD_2400', description: '2400 bps' },
  { value: 6, name: 'BAUD_4800', description: '4800 bps' },
  { value: 7, name: 'BAUD_9600', description: '9600 bps' },
  { value: 8, name: 'BAUD_19200', description: '19200 bps' },
  { value: 9, name: 'BAUD_38400', description: '38400 bps' },
  { value: 10, name: 'BAUD_57600', description: '57600 bps' },
  { value: 11, name: 'BAUD_115200', description: '115200 bps' },
  { value: 12, name: 'BAUD_230400', description: '230400 bps' },
  { value: 13, name: 'BAUD_460800', description: '460800 bps' },
  { value: 14, name: 'BAUD_576000', description: '576000 bps' },
  { value: 15, name: 'BAUD_921600', description: '921600 bps' }
];

// Serial mode options matching protobuf enum
export const SERIAL_MODE_OPTIONS = [
  { value: 0, name: 'DEFAULT', description: 'Default mode' },
  { value: 1, name: 'SIMPLE', description: 'Simple ASCII mode' },
  { value: 2, name: 'PROTO', description: 'Protobuf API mode' },
  { value: 3, name: 'TEXTMSG', description: 'Text message mode' },
  { value: 4, name: 'NMEA', description: 'NMEA GPS mode' },
  { value: 5, name: 'CALTOPO', description: 'CalTopo mode' },
  { value: 6, name: 'WS85', description: 'WS85 weather station' },
  { value: 7, name: 'VE_DIRECT', description: 'VE.Direct (deprecated, never worked in firmware)' },
  { value: 8, name: 'MS_CONFIG', description: 'Config mode' }
];
