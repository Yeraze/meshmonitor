import { describe, it, expect } from 'vitest';
import {
  batteryChemistryKey,
  deriveEstimatedBatteryRows,
  estimateBatteryPercent,
  ESTIMATED_BATTERY_TELEMETRY_TYPE,
} from './batteryChemistry';

describe('estimateBatteryPercent (#6600)', () => {
  it('hits the curve points exactly', () => {
    expect(estimateBatteryPercent(4190, 'nmc')).toBe(100);
    expect(estimateBatteryPercent(3990, 'nmc')).toBe(80);
    expect(estimateBatteryPercent(3720, 'nmc')).toBe(50);
    expect(estimateBatteryPercent(3100, 'nmc')).toBe(0);
    expect(estimateBatteryPercent(3300, 'lifepo4')).toBe(60);
  });

  it('interpolates between points', () => {
    // halfway between 3800 (60%) and 3720 (50%)
    expect(estimateBatteryPercent(3760, 'lipo')).toBe(55);
  });

  it('clamps outside the curve', () => {
    expect(estimateBatteryPercent(5000, 'nmc')).toBe(100);
    expect(estimateBatteryPercent(2000, 'lifepo4')).toBe(0);
  });

  it('reads the flat LiFePO4 middle far lower than a Li-ion curve would', () => {
    expect(estimateBatteryPercent(3300, 'lifepo4')).toBe(60);
    expect(estimateBatteryPercent(3300, 'nmc')).toBe(10);
  });

  it('uses NMC when no chemistry is set, and nothing for unknown', () => {
    expect(estimateBatteryPercent(3990)).toBe(80);
    expect(estimateBatteryPercent(3990, null)).toBe(80);
    expect(estimateBatteryPercent(3990, 'unknown')).toBeNull();
  });

  it('ignores missing and non-positive readings', () => {
    expect(estimateBatteryPercent(null, 'nmc')).toBeNull();
    expect(estimateBatteryPercent(0, 'nmc')).toBeNull();
    expect(estimateBatteryPercent(Number.NaN, 'nmc')).toBeNull();
  });
});

describe('batteryChemistryKey', () => {
  it('normalizes Meshtastic ids and MeshCore keys', () => {
    expect(batteryChemistryKey('!DEADBEEF')).toBe('!deadbeef');
    expect(batteryChemistryKey('AB'.repeat(32))).toBe('ab'.repeat(32));
  });
  it('rejects anything else', () => {
    expect(batteryChemistryKey('deadbeef')).toBeNull();
    expect(batteryChemistryKey('ab'.repeat(16))).toBeNull();
    expect(batteryChemistryKey(null)).toBeNull();
  });
});

describe('deriveEstimatedBatteryRows', () => {
  const row = (telemetryType: string, value: number, timestamp = 1) => ({ telemetryType, value, timestamp, unit: 'x' });

  it('estimates from MeshCore mV rows', () => {
    const out = deriveEstimatedBatteryRows([row('mc_battery_mv', 3990, 5)], 'nmc');
    expect(out).toEqual([{ telemetryType: ESTIMATED_BATTERY_TELEMETRY_TYPE, value: 80, timestamp: 5, unit: '%' }]);
  });

  it('prefers mc_battery_mv over the remote status volts series', () => {
    const out = deriveEstimatedBatteryRows([row('mc_status_battery_volts', 3.1), row('mc_battery_mv', 4190)], 'nmc');
    expect(out.map((r) => r.value)).toEqual([100]);
  });

  it('estimates from volts rows (remote status, Meshtastic voltage)', () => {
    expect(deriveEstimatedBatteryRows([row('mc_status_battery_volts', 3.99)], 'nmc')[0].value).toBe(80);
    expect(deriveEstimatedBatteryRows([row('voltage', 3.99)], null)[0].value).toBe(80);
  });

  it('adds nothing when the node reports batteryLevel, or chemistry is unknown', () => {
    expect(deriveEstimatedBatteryRows([row('voltage', 3.9), row('batteryLevel', 70)], 'nmc')).toEqual([]);
    expect(deriveEstimatedBatteryRows([row('mc_battery_mv', 3900)], 'unknown')).toEqual([]);
  });
});
