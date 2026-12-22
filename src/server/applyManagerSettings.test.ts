/**
 * Regression test for the per-source scheduler bootstrap gap (see PR-follow-up
 * to #2708-era auto-traceroute bug):
 *
 * On multi-source installs, only the singleton manager had per-source scheduler
 * settings applied at startup. Additional `new MeshtasticManager(sourceId, ...)`
 * instances kept class-field defaults, so auto-traceroute / LocalStats /
 * key-repair silently never fired for any source after the first one.
 *
 * Pin the contract: applyManagerSettings() must call setTracerouteInterval,
 * setLocalStatsInterval, and setKeyRepairSettings with values resolved via
 * getSettingForSource (per-source → global fallback).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  applyManagerSettings,
  reapplyKeyRepairSettings,
  reapplyRemoteAdminScannerInterval,
  resolveKeyRepairSettings,
  resolveRemoteAdminScannerIntervalMinutes,
} from './applyManagerSettings.js';

type Settings = Record<string, string | null>;

function makeDbStub(settings: Settings) {
  return {
    settings: {
      async getSetting(key: string) {
        return settings[key] ?? null;
      },
      async getSettingForSource(sourceId: string | null | undefined, key: string) {
        if (sourceId) {
          const scoped = settings[`source:${sourceId}:${key}`];
          if (scoped !== undefined && scoped !== null) return scoped;
        }
        return settings[key] ?? null;
      },
    },
  } as any;
}

function makeManagerStub() {
  return {
    setTracerouteInterval: vi.fn(),
    setLocalStatsInterval: vi.fn(),
    setKeyRepairSettings: vi.fn(),
  } as any;
}

describe('applyManagerSettings — per-source scheduler bootstrap', () => {
  it('applies per-source tracerouteIntervalMinutes when present', async () => {
    const db = makeDbStub({
      'source:SRC-A:tracerouteIntervalMinutes': '15',
      tracerouteIntervalMinutes: '0',
    });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setTracerouteInterval).toHaveBeenCalledWith(15);
  });

  it('falls back to global tracerouteIntervalMinutes when no per-source override', async () => {
    const db = makeDbStub({ tracerouteIntervalMinutes: '10' });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-B', db);

    expect(mgr.setTracerouteInterval).toHaveBeenCalledWith(10);
  });

  it('applies per-source localStatsIntervalMinutes', async () => {
    const db = makeDbStub({ 'source:SRC-A:localStatsIntervalMinutes': '7' });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setLocalStatsInterval).toHaveBeenCalledWith(7);
  });

  it('applies key repair settings with correct coercions', async () => {
    const db = makeDbStub({
      autoKeyManagementEnabled: 'true',
      autoKeyManagementIntervalMinutes: '8',
      autoKeyManagementMaxExchanges: '4',
      autoKeyManagementAutoPurge: 'true',
      autoKeyManagementImmediatePurge: 'false',
    });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setKeyRepairSettings).toHaveBeenCalledWith({
      enabled: true,
      intervalMinutes: 8,
      maxExchanges: 4,
      autoPurge: true,
      immediatePurge: false,
    });
  });

  it('uses key repair defaults when settings are missing', async () => {
    const db = makeDbStub({});
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setKeyRepairSettings).toHaveBeenCalledWith({
      enabled: false,
      intervalMinutes: 5,
      maxExchanges: 3,
      autoPurge: false,
      immediatePurge: false,
    });
  });

  it('skips setTracerouteInterval when value out of range', async () => {
    const db = makeDbStub({ 'source:SRC-A:tracerouteIntervalMinutes': '999' });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setTracerouteInterval).not.toHaveBeenCalled();
  });

  it('skips setTracerouteInterval when value is not a number', async () => {
    const db = makeDbStub({ 'source:SRC-A:tracerouteIntervalMinutes': 'abc' });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setTracerouteInterval).not.toHaveBeenCalled();
  });

  it('raises a stored traceroute interval of 1 or 2 minutes to the 3-minute minimum', async () => {
    const db = makeDbStub({ 'source:SRC-A:tracerouteIntervalMinutes': '2' });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setTracerouteInterval).toHaveBeenCalledWith(3);
  });

  it('allows 0 (disabled) for traceroute interval', async () => {
    const db = makeDbStub({ 'source:SRC-A:tracerouteIntervalMinutes': '0' });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setTracerouteInterval).toHaveBeenCalledWith(0);
  });

  it('per-source value wins over global for both interval settings', async () => {
    const db = makeDbStub({
      tracerouteIntervalMinutes: '0',
      localStatsIntervalMinutes: '60',
      'source:SRC-A:tracerouteIntervalMinutes': '15',
      'source:SRC-A:localStatsIntervalMinutes': '5',
    });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setTracerouteInterval).toHaveBeenCalledWith(15);
    expect(mgr.setLocalStatsInterval).toHaveBeenCalledWith(5);
  });

  // #4412 Phase 2: localStatsIntervalMinutes now routes through the shared
  // getLocalStatsIntervalMinutes accessor (nodeDisplaySettings.ts), which
  // ALWAYS calls setLocalStatsInterval — clamping a missing/invalid stored
  // value to the hardcoded default (15) instead of skipping the call
  // outright. See the equivalence proof in applyManagerSettings.ts: the
  // class-field default was already 15, so this is behavior-preserving.
  it('#4412 Phase 2: calls setLocalStatsInterval(15) when no value is stored at all', async () => {
    const db = makeDbStub({});
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setLocalStatsInterval).toHaveBeenCalledTimes(1);
    expect(mgr.setLocalStatsInterval).toHaveBeenCalledWith(15);
  });

  it('#4412 Phase 2: an out-of-range stored localStatsIntervalMinutes resolves to the default (15) instead of being skipped', async () => {
    const db = makeDbStub({ 'source:SRC-A:localStatsIntervalMinutes': '999' });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setLocalStatsInterval).toHaveBeenCalledTimes(1);
    expect(mgr.setLocalStatsInterval).toHaveBeenCalledWith(15);
  });
});

/**
 * #6365: per-source Auto Key Management and Remote Admin Scanner settings.
 *
 * This stub mirrors the real SettingsRepository: getSettingForSource() reads
 * ONLY the source's own row (no global fallback since #2839/#2840), so the
 * fallback under test has to come from the code, not from the stub.
 */
function makeRepoLikeDbStub(settings: Settings) {
  return {
    settings: {
      async getSetting(key: string) {
        return settings[key] ?? null;
      },
      async getSettingForSource(sourceId: string | null | undefined, key: string) {
        return settings[sourceId ? `source:${sourceId}:${key}` : key] ?? null;
      },
    },
  } as any;
}

function makeRegistryStub(managers: any[]) {
  return {
    getManager: (id: string) => managers.find((m) => m.sourceId === id),
    getAllManagers: () => managers,
  };
}

function makeSchedulerManager(sourceId: string, sourceType = 'meshtastic_tcp') {
  return {
    sourceId,
    sourceType,
    setKeyRepairSettings: vi.fn(),
    setRemoteAdminScannerInterval: vi.fn(),
  } as any;
}

describe('per-source key repair and remote admin scanner settings (#6365)', () => {
  it('applyManagerSettings uses the source key repair override over the global value', async () => {
    const db = makeRepoLikeDbStub({
      autoKeyManagementEnabled: 'false',
      autoKeyManagementIntervalMinutes: '5',
      'source:SRC-A:autoKeyManagementEnabled': 'true',
      'source:SRC-A:autoKeyManagementIntervalMinutes': '12',
      'source:SRC-A:autoKeyManagementMaxExchanges': '6',
    });
    const mgr = makeManagerStub();

    await applyManagerSettings(mgr, 'SRC-A', db);

    expect(mgr.setKeyRepairSettings).toHaveBeenCalledWith({
      enabled: true,
      intervalMinutes: 12,
      maxExchanges: 6,
      autoPurge: false,
      immediatePurge: false,
    });
  });

  it('resolveKeyRepairSettings falls back to the global value key by key', async () => {
    const db = makeRepoLikeDbStub({
      autoKeyManagementEnabled: 'true',
      autoKeyManagementIntervalMinutes: '20',
      autoKeyManagementAutoPurge: 'true',
      'source:SRC-A:autoKeyManagementIntervalMinutes': '7',
    });

    expect(await resolveKeyRepairSettings(db, 'SRC-A')).toEqual({
      enabled: true,
      intervalMinutes: 7,
      maxExchanges: 3,
      autoPurge: true,
      immediatePurge: false,
    });
  });

  it('resolveKeyRepairSettings clamps stored values the manager setter would reject', async () => {
    const db = makeRepoLikeDbStub({
      'source:SRC-A:autoKeyManagementIntervalMinutes': '999',
      'source:SRC-A:autoKeyManagementMaxExchanges': '0',
    });

    const resolved = await resolveKeyRepairSettings(db, 'SRC-A');
    expect(resolved.intervalMinutes).toBe(60);
    expect(resolved.maxExchanges).toBe(1);
  });

  it('resolveRemoteAdminScannerIntervalMinutes: the source row only, never the global one', async () => {
    const db = makeRepoLikeDbStub({
      remoteAdminScannerIntervalMinutes: '30',
      'source:SRC-A:remoteAdminScannerIntervalMinutes': '0',
      'source:SRC-B:remoteAdminScannerIntervalMinutes': '15',
    });

    expect(await resolveRemoteAdminScannerIntervalMinutes(db, 'SRC-A')).toBe(0);
    expect(await resolveRemoteAdminScannerIntervalMinutes(db, 'SRC-B')).toBe(15);
    // SRC-C has no row of its own: the legacy global 30 must not arm it.
    expect(await resolveRemoteAdminScannerIntervalMinutes(db, 'SRC-C')).toBe(0);
    expect(await resolveRemoteAdminScannerIntervalMinutes(makeRepoLikeDbStub({}), 'SRC-C')).toBe(0);
  });

  it('a per-source re-apply touches only that source manager', async () => {
    const db = makeRepoLikeDbStub({
      'source:SRC-A:autoKeyManagementEnabled': 'true',
      'source:SRC-A:remoteAdminScannerIntervalMinutes': '10',
    });
    const a = makeSchedulerManager('SRC-A');
    const b = makeSchedulerManager('SRC-B');
    const registry = makeRegistryStub([a, b]);

    await reapplyKeyRepairSettings(registry, db, 'SRC-A');
    await reapplyRemoteAdminScannerInterval(registry, db, 'SRC-A');

    expect(a.setKeyRepairSettings).toHaveBeenCalledTimes(1);
    expect(a.setKeyRepairSettings.mock.calls[0][0].enabled).toBe(true);
    expect(a.setRemoteAdminScannerInterval).toHaveBeenCalledWith(10);
    expect(b.setKeyRepairSettings).not.toHaveBeenCalled();
    expect(b.setRemoteAdminScannerInterval).not.toHaveBeenCalled();
  });

  it('a global re-apply reaches every Meshtastic source; key repair falls back to global, the scanner does not', async () => {
    const db = makeRepoLikeDbStub({
      autoKeyManagementEnabled: 'true',
      autoKeyManagementIntervalMinutes: '15',
      remoteAdminScannerIntervalMinutes: '20',
      'source:SRC-B:autoKeyManagementEnabled': 'false',
      'source:SRC-B:remoteAdminScannerIntervalMinutes': '25',
    });
    const a = makeSchedulerManager('SRC-A');
    const b = makeSchedulerManager('SRC-B');
    const mqtt = makeSchedulerManager('MQTT-1', 'mqtt_broker');
    const registry = makeRegistryStub([a, b, mqtt]);

    await reapplyKeyRepairSettings(registry, db, null);
    await reapplyRemoteAdminScannerInterval(registry, db, null);

    expect(a.setKeyRepairSettings.mock.calls[0][0]).toMatchObject({ enabled: true, intervalMinutes: 15 });
    // SRC-A has no scanner row: it stays off despite the global 20.
    expect(a.setRemoteAdminScannerInterval).toHaveBeenCalledWith(0);
    expect(b.setKeyRepairSettings.mock.calls[0][0]).toMatchObject({ enabled: false, intervalMinutes: 15 });
    expect(b.setRemoteAdminScannerInterval).toHaveBeenCalledWith(25);
    expect(mqtt.setKeyRepairSettings).not.toHaveBeenCalled();
    expect(mqtt.setRemoteAdminScannerInterval).not.toHaveBeenCalled();
  });

  it('a per-source re-apply for a non-Meshtastic or unregistered source does nothing', async () => {
    const db = makeRepoLikeDbStub({ autoKeyManagementEnabled: 'true' });
    const a = makeSchedulerManager('SRC-A');
    const mqtt = makeSchedulerManager('MQTT-1', 'mqtt_broker');
    const registry = makeRegistryStub([a, mqtt]);

    await reapplyKeyRepairSettings(registry, db, 'MQTT-1');
    await reapplyKeyRepairSettings(registry, db, 'GONE');

    expect(a.setKeyRepairSettings).not.toHaveBeenCalled();
    expect(mqtt.setKeyRepairSettings).not.toHaveBeenCalled();
  });

  it('a global re-apply keeps going when one source throws', async () => {
    const base = makeRepoLikeDbStub({
      autoKeyManagementEnabled: 'true',
      'source:SRC-B:remoteAdminScannerIntervalMinutes': '25',
    });
    // Reading SRC-A's rows fails (e.g. a DB error); SRC-B must still be applied.
    const db = {
      settings: {
        getSetting: base.settings.getSetting,
        async getSettingForSource(sourceId: string | null | undefined, key: string) {
          if (sourceId === 'SRC-A') throw new Error('db down');
          return base.settings.getSettingForSource(sourceId, key);
        },
      },
    } as any;
    const a = makeSchedulerManager('SRC-A');
    const b = makeSchedulerManager('SRC-B');
    const registry = makeRegistryStub([a, b]);

    await expect(reapplyKeyRepairSettings(registry, db, null)).resolves.toBeUndefined();
    await expect(reapplyRemoteAdminScannerInterval(registry, db, null)).resolves.toBeUndefined();

    expect(a.setKeyRepairSettings).not.toHaveBeenCalled();
    expect(b.setKeyRepairSettings.mock.calls[0][0]).toMatchObject({ enabled: true });
    expect(b.setRemoteAdminScannerInterval).toHaveBeenCalledWith(25);
  });

  it('a global re-apply keeps going when one manager setter throws', async () => {
    const db = makeRepoLikeDbStub({ autoKeyManagementEnabled: 'true' });
    const a = makeSchedulerManager('SRC-A');
    a.setKeyRepairSettings.mockImplementation(() => { throw new Error('bad'); });
    a.setRemoteAdminScannerInterval.mockImplementation(() => { throw new Error('bad'); });
    const b = makeSchedulerManager('SRC-B');
    const registry = makeRegistryStub([a, b]);

    await reapplyKeyRepairSettings(registry, db, null);
    await reapplyRemoteAdminScannerInterval(registry, db, null);

    expect(b.setKeyRepairSettings).toHaveBeenCalledTimes(1);
    expect(b.setRemoteAdminScannerInterval).toHaveBeenCalledWith(0);
  });
});
