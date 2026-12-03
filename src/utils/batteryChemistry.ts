/**
 * Battery chemistry → estimated state of charge (#6600).
 *
 * MeshCore nodes (and some Meshtastic nodes) report battery voltage but no
 * percent. With a chemistry known we can estimate one. The estimate is computed
 * at display time from the stored voltage, so changing a node's chemistry
 * re-estimates its whole history.
 *
 * Li-ion and LiFePO4 discharge curves are flat in the middle, so a linear map
 * misreads mid-range charge badly. Each chemistry uses an 11-point resting
 * voltage curve (100% → 0% in 10% steps), interpolated linearly between points.
 *
 * Shared by server (validation) and browser (display): no Node-only imports.
 */

export const BATTERY_CHEMISTRIES = ['nmc', 'lipo', 'lipo_hv', 'lifepo4', 'unknown'] as const;
export type BatteryChemistry = (typeof BATTERY_CHEMISTRIES)[number];

/** Used when the operator has not chosen one; matches meshcore-open's default. */
export const DEFAULT_BATTERY_CHEMISTRY: BatteryChemistry = 'nmc';

/**
 * Millivolts at 100%, 90%, … 0%. NMC/LiPo and LiFePO4 are Meshtastic
 * firmware's OCV_ARRAY curves (src/Power.h). LiPo HV (4.35 V full) is the
 * Li-ion curve stretched to the higher full-charge voltage: an approximation.
 */
/** NMC and LiPo cells share one Li-ion curve; kept as two choices because users know both names. */
const LI_ION = [4190, 4050, 3990, 3890, 3800, 3720, 3630, 3530, 3420, 3300, 3100] as const;
const CURVES: Record<Exclude<BatteryChemistry, 'unknown'>, readonly number[]> = {
  nmc: LI_ION,
  lipo: LI_ION,
  lipo_hv: [4330, 4180, 4110, 4000, 3900, 3810, 3710, 3600, 3480, 3340, 3100],
  lifepo4: [3650, 3400, 3340, 3320, 3300, 3280, 3270, 3260, 3240, 3200, 2500],
};

export function isBatteryChemistry(value: unknown): value is BatteryChemistry {
  return typeof value === 'string' && (BATTERY_CHEMISTRIES as readonly string[]).includes(value);
}

/**
 * Estimated battery percent (0–100, integer) for `millivolts`, or null when
 * the chemistry is `unknown` or the reading is missing / non-positive.
 * A null/undefined chemistry means "not set" and uses the default.
 */
export function estimateBatteryPercent(
  millivolts: number | null | undefined,
  chemistry?: BatteryChemistry | null,
): number | null {
  const chem = chemistry ?? DEFAULT_BATTERY_CHEMISTRY;
  if (chem === 'unknown') return null;
  if (millivolts == null || !Number.isFinite(millivolts) || millivolts <= 0) return null;
  const curve = CURVES[chem];
  if (millivolts >= curve[0]) return 100;
  const last = curve.length - 1;
  if (millivolts <= curve[last]) return 0;
  for (let i = 1; i <= last; i++) {
    const lo = curve[i];
    if (millivolts >= lo) {
      const hi = curve[i - 1];
      const pctHi = 100 - (i - 1) * 10;
      return Math.round(pctHi - ((hi - millivolts) / (hi - lo)) * 10);
    }
  }
  return 0;
}

/**
 * Key a chemistry is stored under: the node's telemetry nodeId. Meshtastic
 * `!xxxxxxxx`, MeshCore 64-hex public key; both lowercased. Null when `raw`
 * is neither.
 */
export function batteryChemistryKey(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return /^![0-9a-f]{8}$/.test(key) || /^[0-9a-f]{64}$/.test(key) ? key : null;
}

/** Derived telemetry type: battery percent estimated from voltage rows. */
export const ESTIMATED_BATTERY_TELEMETRY_TYPE = 'battery_estimated';

/** Voltage series to estimate from, best first, with the factor to millivolts. */
const VOLTAGE_SOURCES: ReadonlyArray<[type: string, toMv: number]> = [
  ['mc_battery_mv', 1],
  ['mc_status_battery_volts', 1000],
  ['voltage', 1000],
];

/** Stored types the estimate is read from (#6674): voltage series, plus `batteryLevel`, which turns it off. */
export const ESTIMATED_BATTERY_INPUT_TYPES: readonly string[] = [
  'batteryLevel',
  ...VOLTAGE_SOURCES.map(([type]) => type),
];

/**
 * Estimated-percent rows for a node's telemetry history, one per voltage row
 * of the best available voltage series. Empty when the node reports its own
 * `batteryLevel` or the chemistry is `unknown`.
 */
export function deriveEstimatedBatteryRows<T extends { telemetryType: string; value: number; unit?: string }>(
  rows: readonly T[],
  chemistry?: BatteryChemistry | null,
): T[] {
  if ((chemistry ?? DEFAULT_BATTERY_CHEMISTRY) === 'unknown') return [];
  if (rows.some((r) => r.telemetryType === 'batteryLevel')) return [];
  for (const [type, toMv] of VOLTAGE_SOURCES) {
    const series = rows.filter((r) => r.telemetryType === type);
    if (series.length === 0) continue;
    const out: T[] = [];
    for (const r of series) {
      const pct = estimateBatteryPercent(Number(r.value) * toMv, chemistry);
      if (pct != null) out.push({ ...r, telemetryType: ESTIMATED_BATTERY_TELEMETRY_TYPE, value: pct, unit: '%' });
    }
    return out;
  }
  return [];
}
