/**
 * Tests for local device-config setters + edit-session flow + config
 * marshalling (#3962 Phase 4.2a PR5 §4e).
 *
 * `DeviceAdminService` is tested against a minimal fake manager implementing
 * only the narrow public surface it depends on (`isTransportReady`,
 * `getLocalNodeInfo`, `sendLocalAdminPacket`, `updateCachedDeviceConfig`,
 * `updateCachedModuleConfig`, `getActualDeviceConfig`, `getActualModuleConfig`,
 * `isDeviceConnected`, `getConnectionAddress`, `sourceId`) — same style as
 * `favoritesService.test.ts` / `adminTransactionService.test.ts`.
 *
 * Invariant I6 (key-repair NodeInfo exchanges route on the node's channel,
 * never PKI DM) has no dedicated test in this file: none of the moved
 * methods reference a channel parameter, destination-resolution, or a DM/PKI
 * path at all — every setter builds a single admin packet addressed to the
 * local node and sends it over the transport. The channel-vs-DM branch this
 * invariant protects lives entirely in code that was NOT moved (out of scope
 * per spec §10 — protobuf dispatch / key-repair flow), so I6 is preserved by
 * non-involvement; the full Vitest suite run (meshtasticManager.positionChannel
 * .test.ts + the key-repair test family) is the actual pin for it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getAllChannels = vi.fn();
const getChannelById = vi.fn();
const upsertNodeAsync = vi.fn();
const setSourceSetting = vi.fn();

vi.mock('../../services/database.js', () => ({
  default: {
    channels: {
      getAllChannels: (...args: unknown[]) => getAllChannels(...args),
      getChannelById: (...args: unknown[]) => getChannelById(...args),
    },
    upsertNodeAsync: (...args: unknown[]) => upsertNodeAsync(...args),
    settings: { setSourceSetting: (...args: unknown[]) => setSourceSetting(...args) },
  },
}));

const createSetDeviceConfigMessage = vi.fn((..._args: unknown[]) => new Uint8Array([1]));
const createSetLoRaConfigMessage = vi.fn((..._args: unknown[]) => new Uint8Array([2]));
const createSetNetworkConfigMessage = vi.fn((..._args: unknown[]) => new Uint8Array([3]));
const createSetChannelMessage = vi.fn((..._args: unknown[]) => new Uint8Array([4]));
const createSetFixedPositionMessage = vi.fn((..._args: unknown[]) => new Uint8Array([5]));
const createSetPositionConfigMessage = vi.fn((..._args: unknown[]) => new Uint8Array([6]));
const createSetMQTTConfigMessage = vi.fn((..._args: unknown[]) => new Uint8Array([7]));
const createSetNeighborInfoConfigMessage = vi.fn((..._args: unknown[]) => new Uint8Array([8]));
const createSetDeviceConfigMessageGeneric = vi.fn((..._args: unknown[]) => new Uint8Array([9]));
const createSetModuleConfigMessageGeneric = vi.fn((..._args: unknown[]) => new Uint8Array([10]));
const createSetOwnerMessage = vi.fn((..._args: unknown[]) => new Uint8Array([11]));
const createBeginEditSettingsMessage = vi.fn((..._args: unknown[]) => new Uint8Array([12]));
const createCommitEditSettingsMessage = vi.fn((..._args: unknown[]) => new Uint8Array([13]));
const createAdminPacket = vi.fn((...args: unknown[]) => args[0] as Uint8Array);

vi.mock('../protobufService.js', () => ({
  default: {
    createSetDeviceConfigMessage: (...args: unknown[]) => createSetDeviceConfigMessage(...args),
    createSetLoRaConfigMessage: (...args: unknown[]) => createSetLoRaConfigMessage(...args),
    createSetNetworkConfigMessage: (...args: unknown[]) => createSetNetworkConfigMessage(...args),
    createSetChannelMessage: (...args: unknown[]) => createSetChannelMessage(...args),
    createSetFixedPositionMessage: (...args: unknown[]) => createSetFixedPositionMessage(...args),
    createSetPositionConfigMessage: (...args: unknown[]) => createSetPositionConfigMessage(...args),
    createSetMQTTConfigMessage: (...args: unknown[]) => createSetMQTTConfigMessage(...args),
    createSetNeighborInfoConfigMessage: (...args: unknown[]) => createSetNeighborInfoConfigMessage(...args),
    createSetDeviceConfigMessageGeneric: (...args: unknown[]) => createSetDeviceConfigMessageGeneric(...args),
    createSetModuleConfigMessageGeneric: (...args: unknown[]) => createSetModuleConfigMessageGeneric(...args),
    createSetOwnerMessage: (...args: unknown[]) => createSetOwnerMessage(...args),
    createBeginEditSettingsMessage: (...args: unknown[]) => createBeginEditSettingsMessage(...args),
    createCommitEditSettingsMessage: (...args: unknown[]) => createCommitEditSettingsMessage(...args),
    createAdminPacket: (...args: unknown[]) => createAdminPacket(...args),
  },
}));

import { DeviceAdminService, MODULE_READ_BACK_ATTEMPTS, MODULE_READ_BACK_TIMEOUT_MS } from './deviceAdminService.js';
import { isModuleConfigNotAppliedError, isModuleConfigUnverifiedError } from '../errors/moduleConfigVerifyError.js';
import { MODULE_FIELD_BY_ID } from '../constants/configTypes.js';

/** Minimal fake implementing only what DeviceAdminService touches on the manager. */
function makeFakeManager(overrides: Partial<{
  sourceId: string;
  transportReady: boolean;
  deviceConnected: boolean;
  localNodeInfo: { nodeNum: number; longName?: string; nodeId?: string; firmwareVersion?: string } | null;
  actualDeviceConfig: any;
  actualModuleConfig: any;
}> = {}) {
  const state = {
    sourceId: overrides.sourceId ?? 'src-1',
    transportReady: overrides.transportReady ?? true,
    deviceConnected: overrides.deviceConnected ?? true,
    localNodeInfo: overrides.localNodeInfo === undefined ? { nodeNum: 111, nodeId: '!0000006f', longName: 'Test Node', firmwareVersion: '2.7.24' } : overrides.localNodeInfo,
    actualDeviceConfig: overrides.actualDeviceConfig ?? null,
    actualModuleConfig: overrides.actualModuleConfig ?? null,
  };

  return {
    state,
    sourceId: state.sourceId,
    isTransportReady: vi.fn(() => state.transportReady),
    isDeviceConnected: vi.fn(() => state.deviceConnected),
    getLocalNodeInfo: vi.fn(() => state.localNodeInfo),
    sendLocalAdminPacket: vi.fn().mockResolvedValue(undefined),
    sendLocalAdminAwaitRejection: vi.fn<(payload: Uint8Array, timeoutMs?: number) => Promise<{ rejected: number | null }>>().mockResolvedValue({ rejected: null }),
    updateCachedDeviceConfig: vi.fn((section: string, values: Record<string, any>, mode: 'merge' | 'replace' = 'merge') => {
      const next = mode === 'replace' ? { ...values } : { ...state.actualDeviceConfig?.[section], ...values };
      state.actualDeviceConfig = { ...state.actualDeviceConfig, [section]: next };
    }),
    updateCachedModuleConfig: vi.fn((section: string, values: Record<string, any>, mode: 'merge' | 'replace' = 'merge') => {
      const next = mode === 'replace' ? { ...values } : { ...state.actualModuleConfig?.[section], ...values };
      state.actualModuleConfig = { ...state.actualModuleConfig, [section]: next };
    }),
    getActualDeviceConfig: vi.fn(() => state.actualDeviceConfig),
    getActualModuleConfig: vi.fn(() => state.actualModuleConfig),
    getConnectionAddress: vi.fn().mockResolvedValue({ nodeIp: '10.0.0.5', tcpPort: 4403 }),
    // Read-back (#5745): each test sets the node's answer.
    readLocalModuleConfig: vi.fn<(configType: number, timeoutMs?: number) => Promise<Record<string, any> | null>>().mockResolvedValue(null),
  };
}

describe('DeviceAdminService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAllChannels.mockResolvedValue([]);
    getChannelById.mockResolvedValue(null);
    upsertNodeAsync.mockResolvedValue(undefined);
    setSourceSetting.mockResolvedValue(undefined);
  });

  describe('setter round-trip', () => {
    it('setDeviceConfig throws when transport is not ready', async () => {
      const mgr = makeFakeManager({ transportReady: false });
      const svc = new DeviceAdminService(mgr as any);
      await expect(svc.setDeviceConfig({ role: 1 })).rejects.toThrow('Not connected to Meshtastic node');
      expect(mgr.sendLocalAdminPacket).not.toHaveBeenCalled();
    });

    it('setDeviceConfig builds an admin packet and sends it over the manager transport', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await svc.setDeviceConfig({ role: 1 });
      expect(createSetDeviceConfigMessage).toHaveBeenCalledWith({ role: 1 }, expect.any(Uint8Array));
      expect(createAdminPacket).toHaveBeenCalledWith(expect.any(Uint8Array), 111, 111);
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
    });

    it('setLoRaConfig sends the packet and updates the cached device config', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await svc.setLoRaConfig({ region: 1 });
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
      expect(mgr.updateCachedDeviceConfig).toHaveBeenCalledWith('lora', { region: 1, transparentMode: false }, 'replace');
    });

    // #6181: set_config replaces the whole LoRaConfig, so the device's own
    // transparent_mode must ride along, and no caller may change it.
    it('setLoRaConfig keeps the device-reported transparentMode, ignoring the caller', async () => {
      const mgr = makeFakeManager({ actualDeviceConfig: { lora: { region: 1, transparentMode: true } } });
      const svc = new DeviceAdminService(mgr as any);
      await svc.setLoRaConfig({ region: 1, hopLimit: 4 });
      expect(createSetLoRaConfigMessage).toHaveBeenCalledWith(
        { region: 1, hopLimit: 4, transparentMode: true }, expect.any(Uint8Array),
      );
      expect(mgr.state.actualDeviceConfig.lora.transparentMode).toBe(true);

      createSetLoRaConfigMessage.mockClear();
      await svc.setLoRaConfig({ region: 1, transparentMode: false });
      expect(createSetLoRaConfigMessage.mock.calls[0][0]).toMatchObject({ transparentMode: true });
    });

    it('setLoRaConfig never turns transparentMode on when the device has it off', async () => {
      const mgr = makeFakeManager({ actualDeviceConfig: { lora: { region: 1 } } });
      const svc = new DeviceAdminService(mgr as any);
      await svc.setLoRaConfig({ region: 1, transparentMode: true });
      expect(createSetLoRaConfigMessage.mock.calls[0][0]).toMatchObject({ transparentMode: false });
    });

    it('setChannelConfig rejects an out-of-range channel index without sending', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await expect(svc.setChannelConfig(8, {})).rejects.toThrow('Channel index must be between 0 and 7');
      expect(mgr.sendLocalAdminPacket).not.toHaveBeenCalled();
    });

    // #5248: set_channel replaces the whole ChannelSettings, so an omitted
    // use_aead must be filled from this source's stored row, not dropped.
    it('setChannelConfig fills an omitted useAead from the stored row for this source', async () => {
      const mgr = makeFakeManager({ sourceId: 'src-aead' });
      const svc = new DeviceAdminService(mgr as any);
      getChannelById.mockResolvedValue({ id: 2, name: 'Sec', useAead: true });
      await svc.setChannelConfig(2, { name: 'Renamed', role: 2 });
      expect(getChannelById).toHaveBeenCalledWith(2, 'src-aead');
      expect(createSetChannelMessage).toHaveBeenCalledWith(
        2, expect.objectContaining({ name: 'Renamed', useAead: true }), expect.any(Uint8Array),
      );
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
    });

    it('setChannelConfig sends useAead=false when there is no stored row', async () => {
      const svc = new DeviceAdminService(makeFakeManager() as any);
      await svc.setChannelConfig(3, { name: 'New' });
      expect(createSetChannelMessage).toHaveBeenCalledWith(
        3, expect.objectContaining({ useAead: false }), expect.any(Uint8Array),
      );
    });

    it('setChannelConfig keeps an explicit useAead without a DB lookup', async () => {
      const svc = new DeviceAdminService(makeFakeManager() as any);
      getChannelById.mockResolvedValue({ id: 1, useAead: true });
      await svc.setChannelConfig(1, { name: 'X', useAead: false });
      expect(getChannelById).not.toHaveBeenCalled();
      expect(createSetChannelMessage).toHaveBeenCalledWith(
        1, expect.objectContaining({ useAead: false }), expect.any(Uint8Array),
      );
    });

    it('setPositionConfig with coordinates writes the DB position then sends the fixed-position and config packets', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await svc.setPositionConfig({ latitude: 1.5, longitude: 2.5, altitude: 10, positionBroadcastSecs: 900 });

      expect(upsertNodeAsync).toHaveBeenCalledWith(
        expect.objectContaining({ nodeNum: 111, latitude: 1.5, longitude: 2.5, altitude: 10 }),
        'src-1'
      );
      // One packet for set_fixed_position, one for the position config itself.
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(2);
      expect(mgr.updateCachedDeviceConfig).toHaveBeenCalledWith('position', { positionBroadcastSecs: 900 }, 'replace');
    });

    it('hands a 0 interval to the encoder as 0 (position and device)', async () => {
      // The local save, and a device-backup restore, both end here. A stored 0
      // means "firmware default" and must not be raised on the way out.
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);

      await svc.setPositionConfig({ positionBroadcastSecs: 0, gpsUpdateInterval: 120 });
      expect(createSetPositionConfigMessage).toHaveBeenCalledWith(
        { positionBroadcastSecs: 0, gpsUpdateInterval: 120 }, expect.any(Uint8Array),
      );

      await svc.setDeviceConfig({ role: 2, nodeInfoBroadcastSecs: 0 });
      expect(createSetDeviceConfigMessage).toHaveBeenCalledWith(
        { role: 2, nodeInfoBroadcastSecs: 0 }, expect.any(Uint8Array),
      );
    });

    it('setTelemetryConfig updates actualModuleConfig via updateCachedModuleConfig (not updateCachedDeviceConfig)', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await svc.setTelemetryConfig({ deviceUpdateInterval: 900 });
      expect(mgr.updateCachedModuleConfig).toHaveBeenCalledWith('telemetry', { deviceUpdateInterval: 900 }, 'replace');
      expect(mgr.updateCachedDeviceConfig).not.toHaveBeenCalled();
    });

    it('setMQTTConfig replaces the cached MQTT module config (it used to land in the device config)', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      const mqtt = { enabled: true, mapReportSettings: { positionPrecision: 0, shouldReportLocation: true } };
      await svc.setMQTTConfig(mqtt);
      expect(createSetMQTTConfigMessage).toHaveBeenCalledWith(mqtt, expect.any(Uint8Array));
      expect(mgr.updateCachedModuleConfig).toHaveBeenCalledWith('mqtt', mqtt, 'replace');
      expect(mgr.updateCachedDeviceConfig).not.toHaveBeenCalled();
    });

    it('setMQTTConfig throws AdminConfigRejectedError and leaves the cache alone when the node refuses (#6439)', async () => {
      const mgr = makeFakeManager();
      mgr.sendLocalAdminAwaitRejection.mockResolvedValue({ rejected: 32 });
      const svc = new DeviceAdminService(mgr as any);
      await expect(svc.setMQTTConfig({ enabled: true })).rejects.toMatchObject({
        isAdminConfigRejectedError: true,
        errorCode: 32,
        errorName: 'BAD_REQUEST',
      });
      expect(mgr.updateCachedModuleConfig).not.toHaveBeenCalled();
    });

    it('setMQTTConfig waits up to 5 s for a refusal, and caches on silence (#6439)', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await svc.setMQTTConfig({ enabled: true });
      expect(mgr.sendLocalAdminAwaitRejection).toHaveBeenCalledWith(expect.any(Uint8Array), 5000);
      expect(mgr.updateCachedModuleConfig).toHaveBeenCalledWith('mqtt', { enabled: true }, 'replace');
    });

    // Each local save caches what it sent in the bucket the protobuf puts it
    // in (Config → device cache, ModuleConfig → module cache), and replaces
    // the section, because firmware assigns the whole struct (#5713 follow-up).
    const SAVES: Array<{
      name: string;
      run: (svc: DeviceAdminService, cfg: Record<string, unknown>) => Promise<void>;
      bucket: 'device' | 'module';
      key: string;
    }> = [
      { name: 'setDeviceConfig', run: (s, c) => s.setDeviceConfig(c), bucket: 'device', key: 'device' },
      { name: 'setLoRaConfig', run: (s, c) => s.setLoRaConfig(c), bucket: 'device', key: 'lora' },
      { name: 'setNetworkConfig', run: (s, c) => s.setNetworkConfig(c), bucket: 'device', key: 'network' },
      { name: 'setPositionConfig', run: (s, c) => s.setPositionConfig(c), bucket: 'device', key: 'position' },
      { name: 'setPowerConfig', run: (s, c) => s.setPowerConfig(c), bucket: 'device', key: 'power' },
      { name: 'setDisplayConfig', run: (s, c) => s.setDisplayConfig(c), bucket: 'device', key: 'display' },
      { name: 'setBluetoothConfig', run: (s, c) => s.setBluetoothConfig(c), bucket: 'device', key: 'bluetooth' },
      { name: 'setMQTTConfig', run: (s, c) => s.setMQTTConfig(c), bucket: 'module', key: 'mqtt' },
      { name: 'setNeighborInfoConfig', run: (s, c) => s.setNeighborInfoConfig(c), bucket: 'module', key: 'neighborInfo' },
      { name: 'setTelemetryConfig', run: (s, c) => s.setTelemetryConfig(c), bucket: 'module', key: 'telemetry' },
      { name: "setGenericModuleConfig('serial')", run: (s, c) => s.setGenericModuleConfig('serial', c), bucket: 'module', key: 'serial' },
      { name: "setGenericModuleConfig('statusmessage')", run: (s, c) => s.setGenericModuleConfig('statusmessage', c), bucket: 'module', key: 'statusmessage' },
      { name: "setGenericModuleConfig('extnotif')", run: (s, c) => s.setGenericModuleConfig('extnotif', c), bucket: 'module', key: 'externalNotification' },
      { name: "setGenericModuleConfig('meshbeacon')", run: (s, c) => s.setGenericModuleConfig('meshbeacon', c), bucket: 'module', key: 'meshBeacon' },
    ];

    it.each(SAVES)('$name caches into the $bucket config as $key, replacing the section', async ({ run, bucket, key }) => {
      const stale = { staleField: 99 };
      const mgr = makeFakeManager({
        actualDeviceConfig: bucket === 'device' ? { [key]: stale } : {},
        actualModuleConfig: bucket === 'module' ? { [key]: stale } : {},
      });
      const svc = new DeviceAdminService(mgr as any);
      const sent = { enabled: true, someInterval: 300 };
      await run(svc, sent);
      // setLoRaConfig always adds the device's own transparentMode (#6181).
      const expected = key === 'lora' ? { ...sent, transparentMode: false } : sent;

      const own = bucket === 'device' ? mgr.updateCachedDeviceConfig : mgr.updateCachedModuleConfig;
      const other = bucket === 'device' ? mgr.updateCachedModuleConfig : mgr.updateCachedDeviceConfig;
      expect(own).toHaveBeenCalledTimes(1);
      expect(own).toHaveBeenCalledWith(key, expected, 'replace');
      expect(other).not.toHaveBeenCalled();

      // The read-back shows exactly what was sent; the field the save left out is gone.
      const cache = bucket === 'device' ? mgr.state.actualDeviceConfig : mgr.state.actualModuleConfig;
      expect(cache[key]).toEqual(expected);
    });

    it('a failed send leaves the cache alone', async () => {
      const mgr = makeFakeManager({ actualModuleConfig: { neighborInfo: { enabled: false } } });
      mgr.sendLocalAdminPacket.mockRejectedValueOnce(new Error('link down'));
      const svc = new DeviceAdminService(mgr as any);
      await expect(svc.setNeighborInfoConfig({ enabled: true })).rejects.toThrow('link down');
      expect(mgr.updateCachedModuleConfig).not.toHaveBeenCalled();
      expect(mgr.state.actualModuleConfig.neighborInfo).toEqual({ enabled: false });
    });

    it('setNodeOwner builds a set_owner admin message', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await svc.setNodeOwner('Long Name', 'SN', true, false);
      expect(createSetOwnerMessage).toHaveBeenCalledWith('Long Name', 'SN', true, expect.any(Uint8Array), false);
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
    });
  });

  describe('edit-session begin/commit ordering', () => {
    it('beginEditSettings sends before commitEditSettings when awaited in sequence', async () => {
      vi.useFakeTimers();
      try {
        const mgr = makeFakeManager();
        const svc = new DeviceAdminService(mgr as any);

        await svc.beginEditSettings();
        expect(createBeginEditSettingsMessage).toHaveBeenCalledTimes(1);
        expect(createCommitEditSettingsMessage).not.toHaveBeenCalled();

        const commitPromise = svc.commitEditSettings();
        // commitEditSettings waits ~2s after sending before resolving (flash-save delay).
        await vi.advanceTimersByTimeAsync(2000);
        await commitPromise;

        expect(createCommitEditSettingsMessage).toHaveBeenCalledTimes(1);
        // begin's send happened strictly before commit's send.
        const beginCallOrder = (mgr.sendLocalAdminPacket as any).mock.invocationCallOrder[0];
        const commitCallOrder = (mgr.sendLocalAdminPacket as any).mock.invocationCallOrder[1];
        expect(beginCallOrder).toBeLessThan(commitCallOrder);
      } finally {
        vi.useRealTimers();
      }
    });

    it('commitEditSettings throws without sending when transport is not ready', async () => {
      const mgr = makeFakeManager({ transportReady: false });
      const svc = new DeviceAdminService(mgr as any);
      await expect(svc.commitEditSettings()).rejects.toThrow('Not connected to Meshtastic node');
      expect(mgr.sendLocalAdminPacket).not.toHaveBeenCalled();
    });
  });

  describe('buildDeviceConfigFromActual', () => {
    it('marshals cached actual config + DB channels into the Configuration-tab shape', async () => {
      const mgr = makeFakeManager({
        actualDeviceConfig: { lora: { region: 1, modemPreset: 0, channelNum: 20, bandwidth: 250 } },
        actualModuleConfig: { mqtt: { enabled: true, address: 'mqtt.example.com' } },
      });
      getAllChannels.mockResolvedValue([
        { id: 0, name: 'Primary', psk: 'AQ==', role: 1, uplinkEnabled: true, downlinkEnabled: true, positionPrecision: 32 },
      ]);
      const svc = new DeviceAdminService(mgr as any);

      const config = await svc.buildDeviceConfigFromActual();

      expect(config.basic).toEqual({
        nodeAddress: '10.0.0.5',
        tcpPort: 4403,
        connected: true,
        nodeId: '!0000006f',
        nodeName: 'Test Node',
        firmwareVersion: '2.7.24',
      });
      expect(config.radio.region).toBe('US');
      expect(config.mqtt.enabled).toBe(true);
      expect(config.mqtt.server).toBe('mqtt.example.com');
      expect(config.channels).toHaveLength(1);
      expect(config.channels[0]).toMatchObject({ index: 0, name: 'Primary' });
    });

    // #7031: a private region table here stopped at 15, so later codes showed
    // as "Unknown (N)". The table itself is checked against the protobuf in
    // regionCodeMapping.test.ts.
    it.each([
      [0, 'UNSET'],
      [15, 'UA_868'],
      [16, 'MY_433'],
      [32, 'EU_N_868'],
      [37, 'ITU2_125CM'],
      [9999, 'Unknown (9999)'],
    ])('shows region code %i as %s and leaves the raw value alone', async (region, label) => {
      const mgr = makeFakeManager({ actualDeviceConfig: { lora: { region } } });
      const svc = new DeviceAdminService(mgr as any);

      const config = await svc.buildDeviceConfigFromActual();

      expect(config.radio.region).toBe(label);
      expect(config.lora.region).toBe(region);
    });

    it('falls back to the single default Primary channel when the DB has none', async () => {
      const mgr = makeFakeManager();
      getAllChannels.mockResolvedValue([]);
      const svc = new DeviceAdminService(mgr as any);

      const config = await svc.buildDeviceConfigFromActual();

      expect(config.channels).toEqual([
        { index: 0, name: 'Primary', psk: 'None', uplinkEnabled: true, downlinkEnabled: true },
      ]);
    });
  });

  // #5745: a verified save writes once, reads the module back, and trusts
  // only the node's answer. The manager's own waiter/timeout is tested in
  // meshtasticManager.readLocalModuleConfig.test.ts; here the fake answers.
  describe('setGenericModuleConfig with verify (#5745)', () => {
    const STATUSMESSAGE_ADMIN_TYPE = 13;
    const SET_MODULE = new Uint8Array([10]);

    it('resolves on a match and caches what the node returned, not what was sent', async () => {
      const mgr = makeFakeManager({ actualModuleConfig: { statusmessage: { nodeStatus: 'old' } } });
      const fromNode = { nodeStatus: 'Monitoring', extraFromNode: 1 };
      mgr.readLocalModuleConfig.mockResolvedValue(fromNode);
      const svc = new DeviceAdminService(mgr as any);

      await svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'Monitoring' }, { verify: true });

      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledWith(SET_MODULE);
      expect(mgr.readLocalModuleConfig).toHaveBeenCalledTimes(1);
      expect(mgr.readLocalModuleConfig).toHaveBeenCalledWith(STATUSMESSAGE_ADMIN_TYPE, MODULE_READ_BACK_TIMEOUT_MS);
      expect(mgr.updateCachedModuleConfig).toHaveBeenCalledTimes(1);
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual(fromNode);
    });

    it('remembers the verified status per source; a verified clear remembers ""', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      mgr.readLocalModuleConfig.mockResolvedValue({ nodeStatus: 'Monitoring' });
      await svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'Monitoring' }, { verify: true });
      expect(setSourceSetting).toHaveBeenLastCalledWith(mgr.sourceId, 'statusMessageLastVerified', 'Monitoring');

      mgr.readLocalModuleConfig.mockResolvedValue({});
      await svc.setGenericModuleConfig('statusmessage', { nodeStatus: '' }, { verify: true });
      expect(setSourceSetting).toHaveBeenLastCalledWith(mgr.sourceId, 'statusMessageLastVerified', '');
      expect(setSourceSetting).toHaveBeenCalledTimes(2);
    });

    it('never remembers an unverified or mismatched save', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      mgr.readLocalModuleConfig.mockResolvedValue({ nodeStatus: 'old' });
      await expect(svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'new' }, { verify: true })).rejects.toThrow();
      mgr.readLocalModuleConfig.mockResolvedValue(null);
      await expect(svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'new' }, { verify: true })).rejects.toThrow();
      expect(setSourceSetting).not.toHaveBeenCalled();
    });

    it('a storage failure does not fail a save the node confirmed', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      mgr.readLocalModuleConfig.mockResolvedValue({ nodeStatus: 'Monitoring' });
      setSourceSetting.mockRejectedValue(new Error('db down'));
      await expect(svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'Monitoring' }, { verify: true })).resolves.toBeUndefined();
    });

    it('reports a verified save in flight until it settles', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      let answer: (section: Record<string, any> | null) => void = () => {};
      mgr.readLocalModuleConfig.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      expect(svc.isVerifiedSaveInFlight()).toBe(false);
      const save = svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'A' }, { verify: true });
      expect(svc.isVerifiedSaveInFlight()).toBe(true);
      answer({ nodeStatus: 'A' });
      await save;
      expect(svc.isVerifiedSaveInFlight()).toBe(false);
    });

    it('does not touch the cache before the node answers', async () => {
      const mgr = makeFakeManager({ actualModuleConfig: { statusmessage: { nodeStatus: 'old' } } });
      let answer: (section: Record<string, any> | null) => void = () => {};
      mgr.readLocalModuleConfig.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      const svc = new DeviceAdminService(mgr as any);

      const save = svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'Monitoring' }, { verify: true });
      await vi.waitFor(() => expect(mgr.readLocalModuleConfig).toHaveBeenCalledTimes(1));
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'old' });

      answer({ nodeStatus: 'Monitoring' });
      await save;
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'Monitoring' });
    });

    it.each([
      ['an empty section', {}],
      ['an empty string', { nodeStatus: '' }],
    ])('verifies a clear when the node answers with %s', async (_name, fromNode) => {
      const mgr = makeFakeManager({ actualModuleConfig: { statusmessage: { nodeStatus: 'old' } } });
      mgr.readLocalModuleConfig.mockResolvedValue(fromNode);
      const svc = new DeviceAdminService(mgr as any);

      await svc.setGenericModuleConfig('statusmessage', { nodeStatus: '' }, { verify: true });

      expect(mgr.readLocalModuleConfig).toHaveBeenCalledTimes(1);
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual(fromNode);
    });

    it('rejects with ModuleConfigNotAppliedError on a mismatch and caches the node value', async () => {
      const mgr = makeFakeManager({ actualModuleConfig: { statusmessage: { nodeStatus: 'old' } } });
      mgr.readLocalModuleConfig.mockResolvedValue({ nodeStatus: 'old' });
      const svc = new DeviceAdminService(mgr as any);

      const error = await svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'Monitoring' }, { verify: true })
        .catch((e: unknown) => e);

      expect(isModuleConfigNotAppliedError(error)).toBe(true);
      expect((error as { nodeConfig: unknown }).nodeConfig).toEqual({ nodeStatus: 'old' });
      // Two reads (the first could be a stale answer), one write.
      expect(mgr.readLocalModuleConfig).toHaveBeenCalledTimes(MODULE_READ_BACK_ATTEMPTS);
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'old' });
    });

    it('a failed clear is a mismatch: the node still holds the old status', async () => {
      const mgr = makeFakeManager();
      mgr.readLocalModuleConfig.mockResolvedValue({ nodeStatus: 'old' });
      const svc = new DeviceAdminService(mgr as any);
      await expect(svc.setGenericModuleConfig('statusmessage', { nodeStatus: '' }, { verify: true }))
        .rejects.toSatisfy(isModuleConfigNotAppliedError);
    });

    it('accepts a match on the second read after a stale first answer', async () => {
      const mgr = makeFakeManager();
      mgr.readLocalModuleConfig
        .mockResolvedValueOnce({ nodeStatus: 'old' })
        .mockResolvedValueOnce({ nodeStatus: 'Monitoring' });
      const svc = new DeviceAdminService(mgr as any);

      await svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'Monitoring' }, { verify: true });

      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'Monitoring' });
    });

    it('retries the read once after no answer, never the write', async () => {
      const mgr = makeFakeManager();
      mgr.readLocalModuleConfig
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ nodeStatus: 'Monitoring' });
      const svc = new DeviceAdminService(mgr as any);

      await svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'Monitoring' }, { verify: true });

      expect(mgr.readLocalModuleConfig).toHaveBeenCalledTimes(2);
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
    });

    it('rejects with ModuleConfigUnverifiedError when no read is answered and leaves the cache alone', async () => {
      const mgr = makeFakeManager({ actualModuleConfig: { statusmessage: { nodeStatus: 'old' } } });
      mgr.readLocalModuleConfig.mockResolvedValue(null);
      const svc = new DeviceAdminService(mgr as any);

      await expect(svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'Monitoring' }, { verify: true }))
        .rejects.toSatisfy(isModuleConfigUnverifiedError);

      expect(mgr.readLocalModuleConfig).toHaveBeenCalledTimes(MODULE_READ_BACK_ATTEMPTS);
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
      expect(mgr.updateCachedModuleConfig).not.toHaveBeenCalled();
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'old' });
    });

    it('a failed write sends no read and leaves the cache alone', async () => {
      const mgr = makeFakeManager({ actualModuleConfig: { statusmessage: { nodeStatus: 'old' } } });
      mgr.sendLocalAdminPacket.mockRejectedValueOnce(new Error('link down'));
      const svc = new DeviceAdminService(mgr as any);

      await expect(svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'x' }, { verify: true }))
        .rejects.toThrow('link down');
      expect(mgr.readLocalModuleConfig).not.toHaveBeenCalled();
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'old' });
    });

    it('runs concurrent verified saves one at a time, each read after its own write', async () => {
      const mgr = makeFakeManager();
      const order: string[] = [];
      let nodeStatus = '';
      const answers: Array<() => void> = [];
      createSetModuleConfigMessageGeneric.mockImplementation((_type: unknown, config: unknown) => {
        // The write "lands" on the fake node when it is built and sent.
        nodeStatus = (config as { nodeStatus: string }).nodeStatus;
        order.push(`write:${nodeStatus}`);
        return SET_MODULE;
      });
      mgr.readLocalModuleConfig.mockImplementation(() => new Promise((resolve) => {
        order.push('read');
        answers.push(() => resolve({ nodeStatus }));
      }));
      const svc = new DeviceAdminService(mgr as any);

      const first = svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'A' }, { verify: true });
      const second = svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'B' }, { verify: true });

      await vi.waitFor(() => expect(answers).toHaveLength(1));
      // The second write waits for the first read-back to end.
      expect(order).toEqual(['write:A', 'read']);
      answers[0]();
      await first;
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1]();
      await second;

      expect(order).toEqual(['write:A', 'read', 'write:B', 'read']);
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'B' });
      createSetModuleConfigMessageGeneric.mockImplementation(() => SET_MODULE);
    });

    it('a failed verified save does not block the next one', async () => {
      const mgr = makeFakeManager();
      mgr.readLocalModuleConfig.mockResolvedValue(null);
      const svc = new DeviceAdminService(mgr as any);
      await expect(svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'A' }, { verify: true })).rejects.toThrow();

      mgr.readLocalModuleConfig.mockResolvedValue({ nodeStatus: 'B' });
      await svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'B' }, { verify: true });
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'B' });
    });

    it('without verify, statusmessage saves as before: no read, optimistic cache', async () => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await svc.setGenericModuleConfig('statusmessage', { nodeStatus: 'x' });
      expect(mgr.readLocalModuleConfig).not.toHaveBeenCalled();
      expect(mgr.state.actualModuleConfig.statusmessage).toEqual({ nodeStatus: 'x' });
    });

    it.each(['serial', 'meshbeacon', 'extnotif'])('verify is ignored for %s: no read is sent', async (moduleType) => {
      const mgr = makeFakeManager();
      const svc = new DeviceAdminService(mgr as any);
      await svc.setGenericModuleConfig(moduleType, { enabled: true }, { verify: true });
      expect(mgr.readLocalModuleConfig).not.toHaveBeenCalled();
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledTimes(1);
      expect(mgr.updateCachedModuleConfig).toHaveBeenCalledWith(MODULE_FIELD_BY_ID[moduleType], { enabled: true }, 'replace');
    });
  });
});
