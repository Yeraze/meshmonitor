/**
 * Node Display settings — the ten per-source keys seeded by migration 131
 * and their hardcoded defaults (epic #4412 Phase 2 WP1), plus the three
 * unseeded likely-aircraft detection keys (#5364/#5365 Phase 1 WP5) that
 * route through the same per-source Node Display machinery. See
 * `NODE_DISPLAY_SEEDED_KEYS` vs. `AIRCRAFT_NODE_DISPLAY_KEYS` below for the
 * split and why it exists.
 *
 * Isomorphic, zero imports. Lives in `src/constants/` (not
 * `src/server/constants/settings.ts`) because that file is server-only and
 * holds *key allowlists*, not values — Phase 3 needs these defaults in
 * client code, and today the frontend imports only `type` from
 * `src/server/**`. See `src/utils/hopEmoji.ts` for the same "shared rather
 * than server-only" precedent.
 *
 * The interview's "no runtime global fallback" decision (epic doc) means a
 * source with no stored per-source value falls straight through to the
 * hardcoded default here — never to a neighbouring source's value, and
 * never to the legacy un-namespaced global row. This module is the single
 * place those literals live; do not hardcode any of them elsewhere.
 */

/** The frozen ten keys seeded by migration 131. Do not add to this list. */
export const NODE_DISPLAY_SEEDED_KEYS = [
  'maxNodeAgeHours',
  'inactiveNodeThresholdHours',
  'inactiveNodeCheckIntervalMinutes',
  'inactiveNodeCooldownHours',
  'localStatsIntervalMinutes',
  'nodeHopsCalculation',
  'hideIncompleteNodes',
  'nodeDimmingEnabled',
  'nodeDimmingStartHours',
  'nodeDimmingMinOpacity',
] as const;
export type NodeDisplaySeededKey = typeof NODE_DISPLAY_SEEDED_KEYS[number];

/**
 * Likely-aircraft detection (#5364/#5365). Per-source, unseeded: unset falls
 * through to `parseAircraftSettings`'s hardcoded default
 * (`src/utils/aircraftClassification.ts`) rather than to a migration 131 seed
 * row. Routed through Settings -> Node Display alongside the frozen ten, but
 * kept out of `NODE_DISPLAY_SEEDED_KEYS`/`NODE_DISPLAY_DEFAULT_STRINGS` so
 * migration 131's seed table — a statement about a point in time — never
 * needs a new entry.
 */
export const AIRCRAFT_NODE_DISPLAY_KEYS = [
  'aircraftDetectionEnabled',
  'aircraftAglThresholdMeters',
  'aircraftMslThresholdMeters',
  // Phase 2 age-out (#5364/#5365). The server-written
  // `aircraftAgeOutLastRunAt`/`aircraftAgeOutLastResult` are NOT here: they
  // are read-only status, never posted from the form.
  'aircraftAgeOutEnabled',
  'aircraftAgeOutHours',
  'aircraftAgeOutAction',
  // #5704: ask a newly flagged aircraft for its position (opt-in; transmits).
  'aircraftPositionRequestsEnabled',
] as const;
export type AircraftNodeDisplayKey = typeof AIRCRAFT_NODE_DISPLAY_KEYS[number];

/**
 * Sign-flipped position correction (#5363). Per-source and unseeded, like the
 * aircraft keys: unset falls through to `parseSignFlipSettings`' defaults
 * (off, 500 km, own-node reference) in `src/utils/signFlipPosition.ts`.
 */
export const SIGN_FLIP_NODE_DISPLAY_KEYS = [
  'signFlipCorrectionEnabled',
  'signFlipCorrectionRangeKm',
  'signFlipReferenceLatitude',
  'signFlipReferenceLongitude',
] as const;
export type SignFlipNodeDisplayKey = typeof SIGN_FLIP_NODE_DISPLAY_KEYS[number];

/** Every key the Node Display section routes to the scoped `?sourceId=` POST, and the GET back-fill skips. */
export const NODE_DISPLAY_SETTING_KEYS = [
  ...NODE_DISPLAY_SEEDED_KEYS,
  ...AIRCRAFT_NODE_DISPLAY_KEYS,
  ...SIGN_FLIP_NODE_DISPLAY_KEYS,
] as const;
export type NodeDisplaySettingKey = typeof NODE_DISPLAY_SETTING_KEYS[number];

/**
 * Canonical STORED string form of each default. MUST stay byte-identical to
 * `NODE_DISPLAY_SEED` in migration 131 (booleans are '0'/'1', never
 * 'false'/'true' — see the Phase 1 deviations log). Enforced by
 * nodeDisplayDefaults.test.ts; migration 131 must NOT import this (a
 * migration is a statement about a point in time — see 131's file-level
 * comment). Keyed on `NodeDisplaySeededKey` only — the aircraft keys are
 * unseeded (see `AIRCRAFT_NODE_DISPLAY_KEYS` above) and have no entry here.
 */
export const NODE_DISPLAY_DEFAULT_STRINGS: Readonly<Record<NodeDisplaySeededKey, string>> = {
  maxNodeAgeHours: '24',
  inactiveNodeThresholdHours: '24',
  inactiveNodeCheckIntervalMinutes: '60',
  inactiveNodeCooldownHours: '24',
  localStatsIntervalMinutes: '15',
  nodeHopsCalculation: 'nodeinfo',
  hideIncompleteNodes: '0',
  nodeDimmingEnabled: '0',
  nodeDimmingStartHours: '1',
  nodeDimmingMinOpacity: '0.3',
};

export const NODE_DISPLAY_NUMERIC_DEFAULTS = {
  maxNodeAgeHours: 24,
  inactiveNodeThresholdHours: 24,
  inactiveNodeCheckIntervalMinutes: 60,
  inactiveNodeCooldownHours: 24,
  localStatsIntervalMinutes: 15,
  nodeDimmingStartHours: 1,
  nodeDimmingMinOpacity: 0.3,
} as const;
export type NodeDisplayNumericKey = keyof typeof NODE_DISPLAY_NUMERIC_DEFAULTS;

export const NODE_DISPLAY_BOOLEAN_DEFAULTS = {
  hideIncompleteNodes: false,
  nodeDimmingEnabled: false,
} as const;
export type NodeDisplayBooleanKey = keyof typeof NODE_DISPLAY_BOOLEAN_DEFAULTS;

export const NODE_DISPLAY_STRING_DEFAULTS = { nodeHopsCalculation: 'nodeinfo' } as const;

/**
 * Accepted ranges. Lifted verbatim from the existing server-side write
 * validation so the read-side clamp and the write-side 400 can never disagree:
 *   maxNodeAgeHours                   settingsRoutes.ts (reads this range)  1..720
 *   inactiveNodeThresholdHours        settingsRoutes.ts:363-368   1..720
 *   inactiveNodeCheckIntervalMinutes  settingsRoutes.ts:370-377   1..1440
 *   inactiveNodeCooldownHours         settingsRoutes.ts:379-384   1..720
 *   localStatsIntervalMinutes         meshtasticManager.setLocalStatsInterval  0..60 (0 = disabled)
 *
 * `nodeDimmingStartHours` and `nodeDimmingMinOpacity` deliberately have NO
 * entry: no backend reads them and no authoritative server-side range exists
 * today. Phase 3 adds theirs from the SettingsTab inputs.
 */
export const NODE_DISPLAY_RANGES: Readonly<Partial<Record<
  NodeDisplayNumericKey, { min: number; max: number; integer: boolean }
>>> = {
  maxNodeAgeHours:                  { min: 0, max: 720,  integer: true }, // 0 = never / show all (#4947)
  inactiveNodeThresholdHours:       { min: 1, max: 720,  integer: true },
  inactiveNodeCheckIntervalMinutes: { min: 1, max: 1440, integer: true },
  inactiveNodeCooldownHours:        { min: 1, max: 720,  integer: true },
  localStatsIntervalMinutes:        { min: 0, max: 60,   integer: true },
};

/**
 * Parse a stored value into a usable number. null/empty/NaN/out-of-range all
 * resolve to the hardcoded default — never to a neighbouring source's value and
 * never to the legacy global row (the interview's "no runtime global fallback"
 * decision). Keys with no range entry are parsed but not bounds-checked.
 *
 * Intentional behaviour change vs. the pre-Phase-2 `parseInt(raw) || 24`
 * pattern: today a stored `'0'` becomes 24 (via `||`) but a stored `'-5'`
 * stays `-5` and inverts every `Date.now() - h*3600e3` window. This clamps
 * out-of-range to the default, matching Phase 1's write validation.
 */
export function parseNodeDisplayNumber(
  key: NodeDisplayNumericKey,
  raw: string | null | undefined,
): number {
  const fallback = NODE_DISPLAY_NUMERIC_DEFAULTS[key];
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const range = NODE_DISPLAY_RANGES[key];
  if (range && (n < range.min || n > range.max)) return fallback;
  return n;
}

/**
 * Infrastructure age cutoff (#4899). A SECOND per-source age window, applied
 * only to MeshCore repeaters and room servers (advType 2/3). Kept deliberately
 * OUTSIDE the frozen ten-key Node Display seed (NODE_DISPLAY_SETTING_KEYS +
 * migration 131) so those remain byte-identical — this is a later, standalone
 * per-source setting that falls through to the default below when unstored
 * (no seed migration needed; parity with the "no runtime global fallback"
 * rule above).
 *
 * Default 720h = 30 days: repeaters re-flood-advertise on a long, often
 * multi-day interval and never send DMs, so a stale `lastHeard` doesn't mean
 * the node left the mesh. `0` = never expire (the escape hatch). Range allows
 * up to a year so operators can pick anything between "same as companions"
 * and "effectively forever".
 */
export const MAX_INFRA_NODE_AGE_HOURS_DEFAULT = 720;
export const MAX_INFRA_NODE_AGE_HOURS_RANGE = { min: 0, max: 8760, integer: true } as const;

/**
 * Parse a stored `maxInfraNodeAgeHours` into a usable number. null/empty/NaN/
 * out-of-range → the default. `0` is a valid stored value meaning "never
 * expire" and is preserved (it is inside the [0, 8760] range).
 */
export function parseMaxInfraNodeAgeHours(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return MAX_INFRA_NODE_AGE_HOURS_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return MAX_INFRA_NODE_AGE_HOURS_DEFAULT;
  if (n < MAX_INFRA_NODE_AGE_HOURS_RANGE.min || n > MAX_INFRA_NODE_AGE_HOURS_RANGE.max) {
    return MAX_INFRA_NODE_AGE_HOURS_DEFAULT;
  }
  return Math.trunc(n);
}

/** '1' | 'true' → true; '0' | 'false' → false; anything else → the default. */
export function parseNodeDisplayBoolean(
  key: NodeDisplayBooleanKey,
  raw: string | null | undefined,
): boolean {
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return NODE_DISPLAY_BOOLEAN_DEFAULTS[key];
}

/**
 * TX-target age window used when `maxNodeAgeHours` is 0 ("unlimited", #5376).
 *
 * `maxNodeAgeHours = 0` means "show every node" for display. The jobs that
 * pick nodes to TRANSMIT to (auto-traceroute, the remote-admin scanner, remote
 * LocalStats polling) must not widen to every node ever heard, so when the
 * node window is unlimited they fall back to this per-source window instead.
 * It does not change how often those jobs fire (their timers set that), only
 * which nodes they may target.
 *
 * Like `maxInfraNodeAgeHours`, it lives OUTSIDE the frozen ten-key Node Display
 * seed: a standalone per-source setting that falls through to the default when
 * unstored. 0 is NOT valid here: this is the bound, not another "unlimited".
 */
export const TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_DEFAULT = 24;
export const TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_RANGE = { min: 1, max: 720, integer: true } as const;

/**
 * Independent Node Details page age window (#5728). Standalone per-source key
 * kept OUTSIDE the frozen ten-key Node Display seed so migration 131 stays
 * byte-identical. Unstored falls back to `maxNodeAgeHours` so upgraders see
 * no behavior change. `0` = never / show all, matching `maxNodeAgeHours`.
 */
export const NODE_DETAILS_MAX_AGE_HOURS_RANGE = { min: 0, max: 720, integer: true } as const;

/**
 * Parse a stored `nodeDetailsMaxAgeHours` into a usable number. null/empty/
 * NaN/out-of-range fall back to `fallbackHours` (typically the source's
 * `maxNodeAgeHours`). `0` is preserved as "show all".
 */
export function parseNodeDetailsMaxAgeHours(
  raw: string | null | undefined,
  fallbackHours: number = NODE_DISPLAY_NUMERIC_DEFAULTS.maxNodeAgeHours,
): number {
  if (raw === null || raw === undefined || raw === '') return fallbackHours;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallbackHours;
  const R = NODE_DETAILS_MAX_AGE_HOURS_RANGE;
  if (n < R.min || n > R.max) return fallbackHours;
  return Math.trunc(n);
}

/**
 * Every key SettingsTab saves through the per-source (`?sourceId=`) POST: the
 * frozen ten Node Display keys plus later standalone per-source keys. The GET
 * route also keeps these out of the global back-fill (no runtime global
 * fallback, #4412 Phase 3 D5).
 */
export const SETTINGS_TAB_PER_SOURCE_KEYS = [
  ...NODE_DISPLAY_SETTING_KEYS,
  'nodeDetailsMaxAgeHours',
  'txTargetMaxAgeHoursWhenUnlimited',
] as const;
export type SettingsTabPerSourceKey = typeof SETTINGS_TAB_PER_SOURCE_KEYS[number];

/** Parse a stored value. null/empty/NaN/out-of-range → the default. */
export function parseTxTargetMaxAgeHoursWhenUnlimited(raw: string | null | undefined): number {
  const fallback = TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_DEFAULT;
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const R = TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_RANGE;
  if (n < R.min || n > R.max) return fallback;
  return Math.trunc(n);
}

/**
 * The age window (hours, always > 0) that TX-selecting jobs use: the node
 * window itself, or the fallback when the node window is 0 / unlimited.
 */
export function resolveTxTargetMaxAgeHours(maxNodeAgeHours: number, fallbackHours: number): number {
  return Number.isFinite(maxNodeAgeHours) && maxNodeAgeHours > 0 ? maxNodeAgeHours : fallbackHours;
}

/** Input ranges for the node-dimming controls (shared by SettingsTab and the MeshCore section). */
export const NODE_DIMMING_RANGES = {
  nodeDimmingStartHours: { min: 0.5, max: 24, step: 0.5 },
  nodeDimmingMinOpacity: { min: 0.1, max: 0.9, step: 0.1 },
} as const;

/** Input ranges for the telemetry retention controls (shared by SettingsTab and the MeshCore section). */
export const TELEMETRY_RETENTION_RANGES = {
  telemetryVisualizationHours: { min: 1, max: 168 },
  // Mirrors FAVORITE_STORAGE_DAYS_MIN/MAX in src/utils/telemetryRetention.ts (#6829).
  favoriteTelemetryStorageDays: { min: 7, max: 3650 },
} as const;
