/**
 * Config Routes Integration Tests
 *
 * Converted from a hand-rolled mirror app (a duplicate `app.get('/api/config', ...)`
 * that never imported configRoutes.ts) to the real router via the route-test
 * harness, per CLAUDE.md: "changed route tests MUST use the harness." This is
 * part of #3502 PR1 — GET /config, GET /config/current, and the POST /config/*
 * setters moved out of server.ts into configRoutes.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import configRoutes from './configRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { sourceManagerRegistry, type ISourceManager } from '../sourceManagerRegistry.js';
import { TxDisabledError } from '../errors/txDisabledError.js';
import { ModuleConfigNotAppliedError, ModuleConfigUnverifiedError } from '../errors/moduleConfigVerifyError.js';
import { MeshtasticManager } from '../meshtasticManager.js';

describe('configRoutes', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => app.use('/', configRoutes),
    });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  describe('GET / (public /api/config, optionalAuth)', () => {
    it('returns the base config shape for an anonymous caller', async () => {
      const agent = await harness.loginAs(null);
      const res = await agent.get('/');

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('meshtasticTcpPort');
      expect(res.body).toHaveProperty('baseUrl');
      // Anonymous callers must not see the node IP.
      expect(res.body).not.toHaveProperty('meshtasticNodeIp');
    });

    // The node address is a connection endpoint: signed in is not enough,
    // it takes `sources:read` (or admin).
    it('withholds the node address from a signed-in caller without sources:read', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get('/').query({ sourceId: harness.sourceA });
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty('meshtasticNodeIp');
      expect(res.body).toHaveProperty('meshtasticTcpPort');
    });

    it('returns the node address to a signed-in caller holding sources:read, and to an admin', async () => {
      await harness.grant(harness.limited.id, 'sources', 'read');
      for (const user of [harness.limited, harness.admin]) {
        const agent = await harness.loginAs(user);
        const res = await agent.get('/').query({ sourceId: harness.sourceA });
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('meshtasticNodeIp');
      }
    });

    it('includes localNodeInfo for an authenticated caller once localNodeNum is set', async () => {
      await harness.db.nodes.upsertNode(
        {
          nodeNum: 2732916556,
          nodeId: '!a2e175b8',
          longName: 'Test Node',
          shortName: 'TEST',
          firmwareVersion: '2.3.0',
          rebootCount: 5,
          lastHeard: Math.floor(Date.now() / 1000),
        },
        harness.sourceA,
      );
      // Persist under the exact key the manager writes on connect (#5377),
      // taken from a real manager rather than restated here.
      const writerKey = new MeshtasticManager(harness.sourceA).localNodeSettingKey('localNodeNum');
      expect(writerKey).toBe(`localNodeNum_${harness.sourceA}`);
      await harness.db.settings.setSetting(writerKey, '2732916556');
      try {
        const agent = await harness.loginAs(harness.admin);
        const res = await agent.get('/').query({ sourceId: harness.sourceA });

        expect(res.status).toBe(200);
        expect(res.body.localNodeInfo).toEqual({
          nodeId: '!a2e175b8',
          longName: 'Test Node',
          shortName: 'TEST',
        });
        expect(res.body.deviceMetadata).toEqual({
          firmwareVersion: '2.3.0',
          rebootCount: 5,
        });

        // Source isolation: source B has no local node of its own and must
        // not inherit source A's.
        const resB = await agent.get('/').query({ sourceId: harness.sourceB });
        expect(resB.body.localNodeInfo).toBeUndefined();
      } finally {
        await harness.db.settings.deleteSetting(writerKey);
      }
    });

    // #6157: DeviceMetadata.ble_address lives only in the live manager's
    // in-memory state (not the nodes row), so the handler reads it from the
    // resolved source manager and includes it only when non-empty.
    // #6321: bootloaderVersion rides the same path (0/absent omitted).
    it('includes the manager\'s bleAddress/bootloaderVersion when the node advertises them, omits them otherwise', async () => {
      await harness.db.nodes.upsertNode(
        {
          nodeNum: 2732916558,
          nodeId: '!a2e175ba',
          longName: 'BLE Node',
          shortName: 'BLE',
          firmwareVersion: '2.8.0',
          rebootCount: 1,
          lastHeard: Math.floor(Date.now() / 1000),
        },
        harness.sourceA,
      );
      const writerKey = new MeshtasticManager(harness.sourceA).localNodeSettingKey('localNodeNum');
      await harness.db.settings.setSetting(writerKey, '2732916558');

      const makeManager = (bleAddress: string | undefined, bootloaderVersion?: number): ISourceManager =>
        ({
          sourceId: harness.sourceA,
          sourceType: 'meshtastic_tcp',
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn().mockResolvedValue(undefined),
          getStatus: vi.fn().mockReturnValue({ sourceId: harness.sourceA, sourceName: 'A', sourceType: 'meshtastic_tcp', connected: true }),
          getLocalNodeInfo: vi.fn().mockReturnValue({
            nodeNum: 2732916558, nodeId: '!a2e175ba', longName: 'BLE Node', shortName: 'BLE',
            firmwareVersion: '2.8.0', bleAddress, bootloaderVersion,
          }),
          isLocalNodeBridged: vi.fn().mockReturnValue(false),
        }) as unknown as ISourceManager;

      try {
        const agent = await harness.loginAs(harness.admin);

        await sourceManagerRegistry.addManager(makeManager('AA:BB:CC:DD:EE:FF', 0x020600));
        const present = await agent.get('/').query({ sourceId: harness.sourceA });
        expect(present.status).toBe(200);
        expect(present.body.deviceMetadata.bleAddress).toBe('AA:BB:CC:DD:EE:FF');
        expect(present.body.deviceMetadata.bootloaderVersion).toBe(0x020600);
        await sourceManagerRegistry.removeManager(harness.sourceA);

        await sourceManagerRegistry.addManager(makeManager(undefined));
        const absent = await agent.get('/').query({ sourceId: harness.sourceA });
        expect(absent.status).toBe(200);
        expect(absent.body.deviceMetadata).not.toHaveProperty('bleAddress');
        expect(absent.body.deviceMetadata).not.toHaveProperty('bootloaderVersion');
      } finally {
        await sourceManagerRegistry.removeManager(harness.sourceA);
        await harness.db.settings.deleteSetting(writerKey);
      }
    });

    it('falls back to the migration-050 per-source row for a source not reconnected since (#5377)', async () => {
      await harness.db.nodes.upsertNode(
        {
          nodeNum: 2732916557,
          nodeId: '!a2e175b9',
          longName: 'Legacy Node',
          shortName: 'LEG',
          lastHeard: Math.floor(Date.now() / 1000),
        },
        harness.sourceA,
      );
      await harness.db.settings.setSourceSetting(harness.sourceA, 'localNodeNum', '2732916557');
      try {
        const agent = await harness.loginAs(harness.admin);
        const res = await agent.get('/').query({ sourceId: harness.sourceA });

        expect(res.status).toBe(200);
        expect(res.body.localNodeInfo).toEqual({
          nodeId: '!a2e175b9',
          longName: 'Legacy Node',
          shortName: 'LEG',
        });
      } finally {
        await harness.db.settings.deleteSetting(`source:${harness.sourceA}:localNodeNum`);
      }
    });

    // The `config` rule of GET /api/poll: the local node's identity and
    // firmware describe one source, and need a signed-in caller holding some
    // grant on THAT source. They used to go to every caller who named it.
    describe('local node identity is per source', () => {
      const NODE_A = 2732916600;
      let keyA: string;

      beforeEach(async () => {
        await harness.db.nodes.upsertNode(
          { nodeNum: NODE_A, nodeId: '!a2e175e8', longName: 'IDENT-A', shortName: 'IDA', firmwareVersion: '2.7.1', rebootCount: 3 },
          harness.sourceA,
        );
        keyA = new MeshtasticManager(harness.sourceA).localNodeSettingKey('localNodeNum');
        await harness.db.settings.setSetting(keyA, String(NODE_A));
      });

      afterEach(async () => {
        await harness.db.settings.deleteSetting(keyA);
      });

      const identityOf = async (user: typeof harness.limited | null, sourceId: string) => {
        const agent = await harness.loginAs(user);
        const res = await agent.get('/').query({ sourceId });
        expect(res.status).toBe(200);
        // The shell needs these whoever asks.
        expect(res.body).toHaveProperty('baseUrl');
        expect(res.body).toHaveProperty('meshtasticTcpPort');
        return res;
      };

      it('withholds it from a signed-in caller with no grant on that source', async () => {
        await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceB);
        const res = await identityOf(harness.limited, harness.sourceA);
        expect(res.body.localNodeInfo).toBeUndefined();
        expect(res.body.deviceMetadata).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain('IDENT-A');
      });

      it('returns it to a signed-in caller holding any grant on that source', async () => {
        await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
        const res = await identityOf(harness.limited, harness.sourceA);
        expect(res.body.localNodeInfo).toEqual({ nodeId: '!a2e175e8', longName: 'IDENT-A', shortName: 'IDA' });
        expect(res.body.deviceMetadata).toEqual({ firmwareVersion: '2.7.1', rebootCount: 3 });
      });

      it('withholds it from a signed-out caller, even when anonymous holds a grant there', async () => {
        await harness.grant(harness.anonymous.id, 'nodes', 'read', harness.sourceA);
        try {
          const res = await identityOf(null, harness.sourceA);
          expect(res.body.localNodeInfo).toBeUndefined();
          expect(res.body.deviceMetadata).toBeUndefined();
          expect(JSON.stringify(res.body)).not.toContain('IDENT-A');
        } finally {
          await harness.revokeAll(harness.anonymous.id);
        }
      });

      it('gives the source\'s own port only with sources:read', async () => {
        await harness.db.sources.updateSource(harness.sourceA, { config: { host: '192.0.2.44', port: 4999 } });
        await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
        const without = await identityOf(harness.limited, harness.sourceA);
        expect(without.body.meshtasticTcpPort).not.toBe(4999);
        expect(JSON.stringify(without.body)).not.toContain('192.0.2.44');
        const withIt = await identityOf(harness.admin, harness.sourceA);
        expect(withIt.body.meshtasticTcpPort).toBe(4999);
        expect(withIt.body.meshtasticNodeIp).toBe('192.0.2.44');
      });
    });

    it('the fallback reply after a failure gives the address only to a caller who may see it', async () => {
      const failing = vi.spyOn(harness.db.settings, 'getLocalNodeNumForSource').mockRejectedValue(new Error('db down'));
      try {
        const limited = await (await harness.loginAs(harness.limited)).get('/');
        expect(limited.status).toBe(200);
        expect(limited.body).toHaveProperty('baseUrl');
        expect(limited.body).not.toHaveProperty('meshtasticNodeIp');
        const admin = await (await harness.loginAs(harness.admin)).get('/');
        expect(admin.body).toHaveProperty('meshtasticNodeIp');
      } finally {
        failing.mockRestore();
      }
    });

    it('handles a missing localNodeNum gracefully', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get('/').query({ sourceId: harness.sourceB });

      expect(res.status).toBe(200);
      expect(res.body.localNodeInfo).toBeUndefined();
      expect(res.body.deviceMetadata).toBeUndefined();
    });
  });

  describe('GET /current (configuration:read gate)', () => {
    it('403s without configuration:read', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get('/current');
      expect(res.status).toBe(403);
    });

    it('200s for admin (bypasses the permission gate)', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get('/current');
      expect(res.status).toBe(200);
    });

    it('403s with no sourceId when the grant is not on the primary source', async () => {
      // 'configuration' is a per-source resource. With no sourceId the route
      // acts on the primary Meshtastic source, so the check is made there. No
      // Meshtastic manager is registered here, so the target is the
      // unconfigured fallback and a grant on source A does not cover it.
      // deviceSourcePermission.scope.test.ts covers the allowed paths.
      await harness.grant(harness.limited.id, 'configuration', 'read', harness.sourceA);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get('/current');
      expect(res.status).toBe(403);
    });
  });

  describe('POST /device (configuration:write gate)', () => {
    it('403s without configuration:write', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/device').send({ nodeAddress: '1.2.3.4' });
      expect(res.status).toBe(403);
    });

    it('409s for a granted source whose device is not connected', async () => {
      // The grant passes the permission gate. Source A has a row but no live
      // manager in this test, so the device guard refuses it rather than let
      // the write fall through to another source's radio.
      await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/device').send({ nodeAddress: '1.2.3.4', sourceId: harness.sourceA });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SOURCE_NOT_CONNECTED');
    });

    it('passes the permission gate for admin without an explicit grant', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post('/device').send({ nodeAddress: '1.2.3.4' });
      expect(res.status).not.toBe(403);
      expect(res.status).toBe(500);
    });
  });

  describe('POST /lora — txEnabled passthrough (#4294)', () => {
    // configRoutes resolves the manager via resolveSourceManager(), which reads
    // the real sourceManagerRegistry. Register a minimal fake manager for
    // harness.sourceA so we can assert on the exact payload forwarded to
    // setLoRaConfig, instead of hitting the unconfigured fallbackManager (which
    // always 500s with "Not connected").
    let setLoRaConfig: ReturnType<typeof vi.fn>;
    let requestModuleConfig: ReturnType<typeof vi.fn>;
    let isTxEnabled: ReturnType<typeof vi.fn>;
    let getConfiguredModemPreset: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
      setLoRaConfig = vi.fn().mockResolvedValue(undefined);
      requestModuleConfig = vi.fn().mockResolvedValue(undefined);
      // Fail-open default, matching the real MeshtasticManager.isTxEnabled()
      // (true until config has arrived / when the caller's payload already
      // carries an explicit txEnabled). Individual tests override this to
      // exercise the omitted-field backfill.
      isTxEnabled = vi.fn().mockReturnValue(true);
      getConfiguredModemPreset = vi.fn().mockReturnValue(undefined);
      const fakeManager: ISourceManager & { setLoRaConfig: typeof setLoRaConfig; requestModuleConfig: typeof requestModuleConfig; isTxEnabled: typeof isTxEnabled } = {
        sourceId: harness.sourceA,
        sourceType: 'meshtastic_tcp',
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
        getStatus: vi.fn().mockReturnValue({ sourceId: harness.sourceA, sourceName: 'Source A', sourceType: 'meshtastic_tcp', connected: true }),
        getLocalNodeInfo: vi.fn().mockReturnValue(null),
        startDistanceDeleteScheduler: vi.fn().mockResolvedValue(undefined),
        stopDistanceDeleteScheduler: vi.fn(),
        setLoRaConfig,
        requestModuleConfig,
        isTxEnabled,
        getConfiguredModemPreset,
        getCurrentConfig: vi.fn().mockReturnValue({
          deviceConfig: { lora: { modemPreset: 9 } },
          moduleConfig: {},
          localNodeInfo: { nodeNum: 1, nodeId: '!00000001', longName: 'L', shortName: 'L', firmwareVersion: '2.7.26.54e0d8d' },
          supportedModules: {},
        }),
        isLocalNodeBridged: vi.fn().mockReturnValue(false),
        getMqttClientProxyState: vi.fn().mockReturnValue(null),
      } as unknown as ISourceManager & { setLoRaConfig: typeof setLoRaConfig; requestModuleConfig: typeof requestModuleConfig; isTxEnabled: typeof isTxEnabled };
      await sourceManagerRegistry.addManager(fakeManager);
      await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
    });

    afterEach(async () => {
      await sourceManagerRegistry.removeManager(harness.sourceA);
    });

    it('passes txEnabled:false through to setLoRaConfig instead of forcing true', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/lora').send({ sourceId: harness.sourceA, txEnabled: false, hopLimit: 3 });

      expect(res.status).toBe(200);
      expect(setLoRaConfig).toHaveBeenCalledWith(expect.objectContaining({ txEnabled: false, hopLimit: 3 }));
    });

    it('passes txEnabled:true through unchanged when the caller sets it', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/lora').send({ sourceId: harness.sourceA, txEnabled: true });

      expect(res.status).toBe(200);
      expect(setLoRaConfig).toHaveBeenCalledWith(expect.objectContaining({ txEnabled: true }));
    });

    // Regression for the whole-struct-replace / proto3 missing-bool hazard:
    // setLoRaConfig sends the device the ENTIRE LoRaConfig, and an omitted
    // bool decodes as false on the radio. When the caller's body doesn't
    // include txEnabled at all (e.g. saving hopLimit from a form with no TX
    // toggle), the route MUST backfill from the device's current state
    // rather than send the field omitted/undefined.
    it('backfills txEnabled from the device state when the caller omits it (radio-kill regression)', async () => {
      isTxEnabled.mockReturnValue(false);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/lora').send({ sourceId: harness.sourceA, hopLimit: 3 });

      expect(res.status).toBe(200);
      expect(setLoRaConfig).toHaveBeenCalledWith(expect.objectContaining({ txEnabled: false, hopLimit: 3 }));
    });

    it('backfills txEnabled:true from the device state when the caller omits it and TX is currently on', async () => {
      isTxEnabled.mockReturnValue(true);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/lora').send({ sourceId: harness.sourceA, hopLimit: 5 });

      expect(res.status).toBe(200);
      expect(setLoRaConfig).toHaveBeenCalledWith(expect.objectContaining({ txEnabled: true, hopLimit: 5 }));
    });

    // #5547: an omitted modemPreset encodes as 0 (LONG_FAST) in the
    // whole-struct replace. The Config tab omits it deliberately when it
    // cannot name the radio's preset, so the route keeps the device's value.
    it('backfills an omitted modemPreset from the device state instead of letting it become LONG_FAST', async () => {
      getConfiguredModemPreset.mockReturnValue(14); // TINY_FAST
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/lora').send({ sourceId: harness.sourceA, usePreset: false, bandwidth: 500 });

      expect(res.status).toBe(200);
      expect(setLoRaConfig).toHaveBeenCalledWith(expect.objectContaining({ modemPreset: 14, usePreset: false, bandwidth: 500 }));
    });

    it('never overrides a modemPreset the caller sent', async () => {
      getConfiguredModemPreset.mockReturnValue(14);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/lora').send({ sourceId: harness.sourceA, modemPreset: 0 });

      expect(res.status).toBe(200);
      expect(setLoRaConfig).toHaveBeenCalledWith(expect.objectContaining({ modemPreset: 0 }));
      expect(getConfiguredModemPreset).not.toHaveBeenCalled();
    });

    // The Config tab reads the local firmware version from this route's
    // localNodeInfo to gate 2.8-only presets (#5547). GET / is a different
    // payload (deviceMetadata.firmwareVersion); the two must not be confused.
    it('GET /current carries the local firmware version on localNodeInfo', async () => {
      // Admin: the limited user already holds this source's one configuration
      // grant row as write, and the route needs read.
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/current?sourceId=${harness.sourceA}`);

      expect(res.status).toBe(200);
      expect(res.body.localNodeInfo.firmwareVersion).toBe('2.7.26.54e0d8d');
      // No Virtual Node client carries MQTT here, so Device → MQTT may warn (#5013).
      expect(res.body.mqttProxyClientAttached).toBe(false);
    });

    it('answers a failed save with the error envelope', async () => {
      setLoRaConfig.mockRejectedValue(new Error('Not connected'));
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/lora').send({ sourceId: harness.sourceA, modemPreset: 0 });

      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({ success: false, code: 'LORA_CONFIG_FAILED', error: 'Failed to set LoRa configuration' });
    });

    it('leaves modemPreset unset when neither the caller nor the device knows it', async () => {
      getConfiguredModemPreset.mockReturnValue(undefined);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/lora').send({ sourceId: harness.sourceA, hopLimit: 3 });

      expect(res.status).toBe(200);
      expect(setLoRaConfig.mock.calls[0][0].modemPreset).toBeUndefined();
    });
  });

  describe('POST /module/request — TX_DISABLED mapping (#4294)', () => {
    it('returns 409 TX_DISABLED when the remote target has transmit disabled', async () => {
      const requestModuleConfig = vi.fn().mockRejectedValue(new TxDisabledError());
      const fakeManager = {
        sourceId: harness.sourceA,
        sourceType: 'meshtastic_tcp',
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
        getStatus: vi.fn().mockReturnValue({ sourceId: harness.sourceA, sourceName: 'Source A', sourceType: 'meshtastic_tcp', connected: true }),
        getLocalNodeInfo: vi.fn().mockReturnValue(null),
        startDistanceDeleteScheduler: vi.fn().mockResolvedValue(undefined),
        stopDistanceDeleteScheduler: vi.fn(),
        requestModuleConfig,
      } as unknown as ISourceManager;
      await sourceManagerRegistry.addManager(fakeManager);
      await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);

      try {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post('/module/request').send({ sourceId: harness.sourceA, configType: 5 });

        expect(res.status).toBe(409);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe('TX_DISABLED');
      } finally {
        await sourceManagerRegistry.removeManager(harness.sourceA);
      }
    });
  });

  /**
   * Both MeshBeacon limits fail *silently* on the device: nanopb caps
   * `broadcast_targets` at max_count:4 and `broadcast_message` at max_size:61
   * (60 bytes + NUL), and one byte or one entry over makes it discard the
   * WHOLE ModuleConfig with no error and no log line. The remote-admin route has
   * guarded this since #3854; this local route had no guard at all until #5062.
   */
  describe('POST /module/meshbeacon — nanopb limit guards (#5062)', () => {
    let setGenericModuleConfig: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
      setGenericModuleConfig = vi.fn().mockResolvedValue(undefined);
      await sourceManagerRegistry.addManager({
        sourceId: harness.sourceA,
        sourceType: 'meshtastic_tcp',
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
        getStatus: vi.fn().mockReturnValue({ sourceId: harness.sourceA, sourceName: 'Source A', sourceType: 'meshtastic_tcp', connected: true }),
        getLocalNodeInfo: vi.fn().mockReturnValue(null),
        startDistanceDeleteScheduler: vi.fn().mockResolvedValue(undefined),
        stopDistanceDeleteScheduler: vi.fn(),
        setGenericModuleConfig,
      } as unknown as ISourceManager);
      await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
    });

    afterEach(async () => {
      await sourceManagerRegistry.removeManager(harness.sourceA);
    });

    async function postBeacon(config: Record<string, unknown>) {
      const agent = await harness.loginAs(harness.limited);
      return agent.post('/module/meshbeacon').send({ sourceId: harness.sourceA, ...config });
    }

    const target = { region: 1, preset: 0, channelIndex: 0 };

    it('accepts exactly four broadcast targets', async () => {
      const res = await postBeacon({ flags: 2, broadcastTargets: [target, target, target, target] });
      expect(res.status).toBe(200);
      expect(setGenericModuleConfig).toHaveBeenCalled();
    });

    it('rejects a fifth broadcast target before touching the device', async () => {
      const res = await postBeacon({ flags: 2, broadcastTargets: [target, target, target, target, target] });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_MESHBEACON_CONFIG');
      expect(res.body.error).toMatch(/at most 4/);
      expect(setGenericModuleConfig).not.toHaveBeenCalled();
    });

    it('accepts a beacon message of exactly 60 bytes', async () => {
      const res = await postBeacon({ flags: 2, broadcastMessage: 'a'.repeat(60) });
      expect(res.status).toBe(200);
      expect(setGenericModuleConfig).toHaveBeenCalled();
    });

    it('rejects a 61-byte beacon message before touching the device', async () => {
      const res = await postBeacon({ flags: 2, broadcastMessage: 'a'.repeat(61) });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/60 bytes/);
      expect(setGenericModuleConfig).not.toHaveBeenCalled();
    });

    it('counts UTF-8 bytes, not characters', async () => {
      // 21 * 3 bytes = 63 bytes from 21 characters.
      const res = await postBeacon({ flags: 2, broadcastMessage: '中'.repeat(21) });
      expect(res.status).toBe(400);
      expect(setGenericModuleConfig).not.toHaveBeenCalled();
    });

    // At the limit it saves; one byte over, nanopb would drop the whole config (#6911).
    it.each([
      ['name', { name: 'a'.repeat(11) }, { name: 'a'.repeat(12) }],
      ['psk', { name: 'x', psk: Buffer.alloc(32, 1).toString('base64') }, { name: 'x', psk: Buffer.alloc(33, 1).toString('base64') }],
    ])('caps the offer channel %s', async (field, fits, over) => {
      expect((await postBeacon({ flags: 2, broadcastOfferChannel: fits })).status).toBe(200);
      setGenericModuleConfig.mockClear();
      const res = await postBeacon({ flags: 2, broadcastOfferChannel: over });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain(`broadcastOfferChannel ${field}`);
      expect(setGenericModuleConfig).not.toHaveBeenCalled();
    });

    it('passes frequency slots through and rejects 0, fractions and text (#6910)', async () => {
      const ok = await postBeacon({ flags: 2, broadcastOfferFrequencySlot: 20, broadcastTargets: [{ region: 1, frequencySlot: 3 }] });
      expect(ok.status).toBe(200);
      expect(setGenericModuleConfig.mock.calls[0][1]).toMatchObject({
        broadcastOfferFrequencySlot: 20,
        broadcastTargets: [{ region: 1, frequencySlot: 3 }],
      });
      setGenericModuleConfig.mockClear();
      for (const slot of [0, 1.5, '20']) {
        expect((await postBeacon({ flags: 2, broadcastOfferFrequencySlot: slot })).status).toBe(400);
        expect((await postBeacon({ flags: 2, broadcastTargets: [{ region: 1, frequencySlot: slot }] })).status).toBe(400);
      }
      expect(setGenericModuleConfig).not.toHaveBeenCalled();
    });

    it('rejects a channel index outside the node channel table', async () => {
      const res = await postBeacon({ flags: 2, broadcastTargets: [{ region: 1, channelIndex: 8 }] });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/channelIndex/);
      expect(setGenericModuleConfig).not.toHaveBeenCalled();
    });

    it('leaves other module types unguarded', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post('/module/serial').send({ sourceId: harness.sourceA, enabled: true });
      expect(res.status).toBe(200);
    });
  });

  /**
   * Quick-status pill (#5616) writes through this route, so its permission gate
   * and its byte limit are tested here.
   *
   * `node_status` is `max_size:80` in module_config.options: a nanopb `char[80]`
   * that holds 79 bytes of text plus the NUL. One byte over and the node drops
   * the whole admin message with no error.
   */
  describe('POST /module/statusmessage — permission and byte limit (#5616)', () => {
    let setGenericModuleConfig: ReturnType<typeof vi.fn>;

    const fakeManager = (sourceId: string): ISourceManager => ({
      sourceId,
      sourceType: 'meshtastic_tcp',
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      getStatus: vi.fn().mockReturnValue({ sourceId, sourceName: sourceId, sourceType: 'meshtastic_tcp', connected: true }),
      getLocalNodeInfo: vi.fn().mockReturnValue(null),
      startDistanceDeleteScheduler: vi.fn().mockResolvedValue(undefined),
      stopDistanceDeleteScheduler: vi.fn(),
      setGenericModuleConfig,
    } as unknown as ISourceManager);

    beforeEach(async () => {
      setGenericModuleConfig = vi.fn().mockResolvedValue(undefined);
      await sourceManagerRegistry.addManager(fakeManager(harness.sourceA));
      await sourceManagerRegistry.addManager(fakeManager(harness.sourceB));
    });

    afterEach(async () => {
      await sourceManagerRegistry.removeManager(harness.sourceA);
      await sourceManagerRegistry.removeManager(harness.sourceB);
    });

    const post = (agent: Awaited<ReturnType<RouteTestHarness['loginAs']>>, sourceId: string, nodeStatus: unknown) =>
      agent.post('/module/statusmessage').send({ sourceId, nodeStatus });

    describe('permission', () => {
      it('saves for a user with configuration:write on that source', async () => {
        await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
        const agent = await harness.loginAs(harness.limited);
        const res = await post(agent, harness.sourceA, 'Available');
        expect(res.status).toBe(200);
        expect(setGenericModuleConfig).toHaveBeenCalledWith('statusmessage', { nodeStatus: 'Available' }, { verify: true });
      });

      it('403s for a user with only configuration:read', async () => {
        await harness.grant(harness.limited.id, 'configuration', 'read', harness.sourceA);
        const agent = await harness.loginAs(harness.limited);
        const res = await post(agent, harness.sourceA, 'Available');
        expect(res.status).toBe(403);
        expect(setGenericModuleConfig).not.toHaveBeenCalled();
      });

      it('403s on another source the user cannot write', async () => {
        await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
        const agent = await harness.loginAs(harness.limited);
        const res = await post(agent, harness.sourceB, 'Available');
        expect(res.status).toBe(403);
        expect(setGenericModuleConfig).not.toHaveBeenCalled();
      });

      it('refuses an anonymous caller', async () => {
        const agent = await harness.loginAs(null);
        const res = await post(agent, harness.sourceA, 'Available');
        expect([401, 403]).toContain(res.status);
        expect(setGenericModuleConfig).not.toHaveBeenCalled();
      });

      it('saves for an admin without an explicit grant', async () => {
        const agent = await harness.loginAs(harness.admin);
        const res = await post(agent, harness.sourceA, 'Available');
        expect(res.status).toBe(200);
      });
    });

    describe('byte limit', () => {
      let agent: Awaited<ReturnType<RouteTestHarness['loginAs']>>;

      beforeEach(async () => {
        await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
        agent = await harness.loginAs(harness.limited);
      });

      it('accepts exactly 79 bytes', async () => {
        const res = await post(agent, harness.sourceA, 'a'.repeat(79));
        expect(res.status).toBe(200);
        expect(setGenericModuleConfig).toHaveBeenCalled();
      });

      it('rejects 80 bytes before touching the device', async () => {
        const res = await post(agent, harness.sourceA, 'a'.repeat(80));
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe('INVALID_STATUSMESSAGE_CONFIG');
        expect(res.body.error).toMatch(/79 bytes/);
        expect(setGenericModuleConfig).not.toHaveBeenCalled();
      });

      it('counts UTF-8 bytes, not characters', async () => {
        // 20 emoji: 20 characters by eye, 40 UTF-16 units, 80 bytes.
        const res = await post(agent, harness.sourceA, '\u{1F7E2}'.repeat(20));
        expect(res.status).toBe(400);
        expect(setGenericModuleConfig).not.toHaveBeenCalled();
      });

      it('accepts emoji that fit', async () => {
        // 19 emoji = 76 bytes.
        const res = await post(agent, harness.sourceA, '\u{1F7E2}'.repeat(19));
        expect(res.status).toBe(200);
      });

      it('accepts an empty status (Clear)', async () => {
        const res = await post(agent, harness.sourceA, '');
        expect(res.status).toBe(200);
        expect(setGenericModuleConfig).toHaveBeenCalledWith('statusmessage', { nodeStatus: '' }, { verify: true });
      });

      it('rejects a status that is not a string', async () => {
        const res = await post(agent, harness.sourceA, { text: 'x' });
        expect(res.status).toBe(400);
        expect(setGenericModuleConfig).not.toHaveBeenCalled();
      });
    });

    // #5745: the service reads the status back from the node. The route turns
    // its two typed failures into their own codes so the UI can say which.
    describe('read-back result (#5745)', () => {
      let agent: Awaited<ReturnType<RouteTestHarness['loginAs']>>;

      beforeEach(async () => {
        await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
        agent = await harness.loginAs(harness.limited);
      });

      it('200s with the same body shape when the node confirms', async () => {
        const res = await post(agent, harness.sourceA, 'Monitoring');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, message: 'statusmessage configuration sent' });
      });

      it('502 STATUSMESSAGE_NOT_APPLIED when the node holds another value', async () => {
        setGenericModuleConfig.mockRejectedValue(new ModuleConfigNotAppliedError('statusmessage', { nodeStatus: 'old' }));
        const res = await post(agent, harness.sourceA, 'Monitoring');
        expect(res.status).toBe(502);
        expect(res.body).toMatchObject({ success: false, code: 'STATUSMESSAGE_NOT_APPLIED' });
        expect(typeof res.body.error).toBe('string');
      });

      it('504 STATUSMESSAGE_UNVERIFIED when the node does not answer', async () => {
        setGenericModuleConfig.mockRejectedValue(new ModuleConfigUnverifiedError('statusmessage'));
        const res = await post(agent, harness.sourceA, 'Monitoring');
        expect(res.status).toBe(504);
        expect(res.body).toMatchObject({ success: false, code: 'STATUSMESSAGE_UNVERIFIED' });
      });

      it('still 500s MODULE_CONFIG_FAILED on any other error', async () => {
        setGenericModuleConfig.mockRejectedValue(new Error('Not connected to Meshtastic node'));
        const res = await post(agent, harness.sourceA, 'Monitoring');
        expect(res.status).toBe(500);
        expect(res.body.code).toBe('MODULE_CONFIG_FAILED');
      });

      it('asks for no read-back on another module', async () => {
        const res = await agent.post('/module/serial').send({ sourceId: harness.sourceA, enabled: true });
        expect(res.status).toBe(200);
        expect(setGenericModuleConfig).toHaveBeenCalledWith('serial', { enabled: true });
      });
    });
  });
});
