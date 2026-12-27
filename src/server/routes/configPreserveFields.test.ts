/**
 * Firmware replaces a whole config section on save, so fields the form does not
 * show must ride along or the save clears them on the node (#6947).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import configRoutes from './configRoutes.js';
import adminRoutes from './adminRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { sourceManagerRegistry, type ISourceManager } from '../sourceManagerRegistry.js';
import { loadProtobufDefinitions, getProtobufRoot } from '../protobufLoader.js';

const LOCAL = 0x0a0b0c0d;
const REMOTE = 0x01020304;
const OCV = [4190, 4050, 3990, 3890, 3800, 3720, 3630, 3530, 3420, 3300, 3100];

describe('config saves keep the fields MeshMonitor does not show (#6947)', () => {
  let harness: RouteTestHarness;
  const save = {
    setNetworkConfig: vi.fn(), setPowerConfig: vi.fn(), setDisplayConfig: vi.fn(), setTelemetryConfig: vi.fn(),
  };
  const sendAdminCommand = vi.fn();
  const sendAdminCommandAwaitAck = vi.fn();
  let remote: { deviceConfig: any; moduleConfig: any } | null;

  beforeAll(async () => {
    await loadProtobufDefinitions();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    Object.values(save).forEach((fn) => fn.mockResolvedValue(undefined));
    sendAdminCommand.mockResolvedValue(undefined);
    sendAdminCommandAwaitAck.mockResolvedValue({ acked: true, errorReason: null, timedOut: false });
    remote = null;
    harness = await createRouteTestApp({
      mount: (app) => { app.use('/admin', adminRoutes); app.use('/', configRoutes); },
    });
    await sourceManagerRegistry.addManager({
      sourceId: harness.sourceA,
      sourceType: 'meshtastic_tcp',
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      getStatus: vi.fn().mockReturnValue({ sourceId: harness.sourceA, sourceName: 'A', sourceType: 'meshtastic_tcp', connected: true }),
      getLocalNodeInfo: vi.fn().mockReturnValue({ nodeNum: LOCAL, nodeId: '!0a0b0c0d', longName: 'Local', shortName: 'L' }),
      startDistanceDeleteScheduler: vi.fn().mockResolvedValue(undefined),
      stopDistanceDeleteScheduler: vi.fn(),
      getSessionPasskey: vi.fn().mockReturnValue(new Uint8Array([1, 2, 3, 4])),
      sendAdminCommand,
      sendAdminCommandAwaitAck,
      getActualDeviceConfig: () => ({
        network: { ethEnabled: true, webAllowedOrigin: 'http://10.0.0.5:8080' },
        power: { ocv: OCV, lsSecs: 300 },
        display: { useLongNodeName: true, use_12hClock: true, screenOnSecs: 60 },
      }),
      getActualModuleConfig: () => ({ telemetry: { airQualityScreenEnabled: true } }),
      getRemoteNodeConfig: () => remote,
      ...save,
    } as unknown as ISourceManager);
  });

  afterEach(async () => {
    await sourceManagerRegistry.removeManager(harness.sourceA);
    await harness.cleanup();
  });

  const post = async (path: string, body: Record<string, unknown>) =>
    (await harness.loginAs(harness.admin)).post(path).send({ sourceId: harness.sourceA, ...body });

  it.each([
    ['/power', { lsSecs: 0 }, 'setPowerConfig', { ocv: OCV, lsSecs: 0 }],
    ['/display', { screenOnSecs: 30 }, 'setDisplayConfig', { useLongNodeName: true, use_12hClock: true, screenOnSecs: 30 }],
    ['/network', { wifiEnabled: true }, 'setNetworkConfig', { ethEnabled: true, webAllowedOrigin: 'http://10.0.0.5:8080', wifiEnabled: true }],
    ['/network', { webAllowedOrigin: '' }, 'setNetworkConfig', { ethEnabled: true, webAllowedOrigin: '' }],
  ] as const)('POST %s %j', async (path, body, method, sent) => {
    expect((await post(path, body)).status).toBe(200);
    expect(save[method]).toHaveBeenCalledWith(sent);
  });

  it('telemetry keeps the air quality screen', async () => {
    const res = await post('/module/telemetry', { deviceUpdateInterval: 900 });
    expect(res.status).toBe(200);
    expect(save.setTelemetryConfig).toHaveBeenCalledWith({ airQualityScreenEnabled: true, deviceUpdateInterval: 900 });
  });

  it('refuses a web origin the node would reject', async () => {
    const res = await post('/network', { webAllowedOrigin: 'http://host/path' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_WEB_ORIGIN');
    expect(save.setNetworkConfig).not.toHaveBeenCalled();
  });

  it('refuses the same origin on the admin command path', async () => {
    const res = await post('/admin/commands', {
      command: 'setNetworkConfig', nodeNum: REMOTE, config: { webAllowedOrigin: 'http://host/path' },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_WEB_ORIGIN');
    expect(sendAdminCommand).not.toHaveBeenCalled();
  });

  const remoteNetworkSave = async (config: Record<string, unknown>) => {
    const res = await post('/admin/commands', { command: 'setNetworkConfig', nodeNum: REMOTE, config });
    expect(res.status).toBe(202);
    const calls = () => [...sendAdminCommand.mock.calls, ...sendAdminCommandAwaitAck.mock.calls];
    await vi.waitFor(() => expect(calls()).toHaveLength(1));
    const type = getProtobufRoot()!.lookupType('meshtastic.AdminMessage');
    return (type.toObject(type.decode(calls()[0][0]), { defaults: true }) as any).setConfig.network;
  };

  it('a remote network save keeps Ethernet, UDP and the stored static IP', async () => {
    remote = {
      deviceConfig: { network: { ethEnabled: true, enabledProtocols: 1, rsyslogServer: 'log:514', ipv4Config: { ip: 0x0101a8c0 } } },
      moduleConfig: {},
    };
    const network = await remoteNetworkSave({ wifiEnabled: true });
    expect(network).toMatchObject({ wifiEnabled: true, ethEnabled: true, enabledProtocols: 1, rsyslogServer: 'log:514' });
    expect(network.ipv4Config.ip).toBe(0x0101a8c0);
  });

  it('a remote network save with nothing cached sends the form alone', async () => {
    expect(await remoteNetworkSave({ wifiEnabled: true })).toMatchObject({ wifiEnabled: true, ethEnabled: false });
  });
});
