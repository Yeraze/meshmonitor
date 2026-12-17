/**
 * #6800 — a lookup-only MQTT bridge stores NodeInfo-type data only, and
 * announces nothing: no event on dataEventEmitter (so no live UI update,
 * automation or notification), no new-node alert (the repository write, not
 * upsertNodeAsync), no packet log, no live map flight.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const payload = { value: {} as Record<string, any> };

vi.mock('../services/database.js', () => ({
  default: {
    upsertNodeAsync: vi.fn(async () => undefined),
    nodes: {
      getNode: vi.fn(async () => null),
      getNodesByNums: vi.fn(async () => new Map()),
      upsertNode: vi.fn(async () => undefined),
      recordMqttConsent: vi.fn(async () => undefined),
    },
    messages: { getMessage: vi.fn(async () => null), insertMessage: vi.fn(async () => true) },
    channels: { upsertChannel: vi.fn(async () => undefined) },
    channelDatabase: {
      findOrCreatePassiveByNameAsync: vi.fn(async () => undefined),
      findOrCreateByNameAndHashAsync: vi.fn(async () => undefined),
    },
    ignoredNodes: {
      isIgnoredCached: vi.fn(() => false),
      addGeoIgnoreAsync: vi.fn(async () => true),
      liftGeoIgnoreAsync: vi.fn(async () => true),
    },
    settings: { getSettingForSource: vi.fn(async () => null) },
    telemetry: { insertTelemetry: vi.fn(async () => undefined) },
    lookupOnlyNodeKeys: { upsertKey: vi.fn(async () => undefined) },
  },
}));

vi.mock('./meshtasticProtobufService.js', () => ({
  default: {
    processPayload: vi.fn(() => payload.value),
    getPortNumName: vi.fn(() => 'X'),
  },
}));

vi.mock('./services/dataEventEmitter.js', () => ({
  dataEventEmitter: {
    emitNodeBatchUpdate: vi.fn(),
    emitNewMessage: vi.fn(),
    emitTelemetry: vi.fn(),
    emitNodeUpdate: vi.fn(),
    emitPacketFlight: vi.fn(),
  },
}));

vi.mock('./services/mqttPacketLogService.js', () => {
  const svc = { logEnvelope: vi.fn(async () => undefined) };
  return { default: svc, mqttPacketLogService: svc };
});

import { ingestServiceEnvelope, LOOKUP_ONLY_PORTNUMS } from './mqttIngestion.js';
import databaseService from '../services/database.js';
import { dataEventEmitter } from './services/dataEventEmitter.js';
import mqttPacketLogService from './services/mqttPacketLogService.js';
import { PortNum } from './constants/meshtastic.js';
import type { ServiceEnvelopeShape } from './mqttPacketFilter.js';

const NODE = 0x9e80e848;

function envelope(portnum: number): ServiceEnvelopeShape {
  return {
    channelId: 'LongFast',
    gatewayId: '!00000001',
    packet: {
      id: 0x12345678,
      from: NODE,
      to: 0xffffffff,
      channel: 0,
      decoded: { portnum, payload: new Uint8Array([0]) },
    },
  };
}

describe('MQTT ingest — lookup-only sources (#6800)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('allows only NODEINFO_APP and MAP_REPORT_APP', () => {
    expect([...LOOKUP_ONLY_PORTNUMS].sort()).toEqual([PortNum.NODEINFO_APP, PortNum.MAP_REPORT_APP].sort());
  });

  it.each([
    ['TEXT_MESSAGE_APP', PortNum.TEXT_MESSAGE_APP],
    ['POSITION_APP', PortNum.POSITION_APP],
    ['TELEMETRY_APP', PortNum.TELEMETRY_APP],
    ['TRACEROUTE_APP', PortNum.TRACEROUTE_APP],
    ['NEIGHBORINFO_APP', PortNum.NEIGHBORINFO_APP],
  ])('skips %s without storing anything', async (_name, portnum) => {
    payload.value = { text: 'hello' };
    const result = await ingestServiceEnvelope({ sourceId: 'lookup', envelope: envelope(portnum), lookupOnly: true });
    expect(result).toEqual({ ingested: false, reason: 'lookup-only', portnum });
    expect(databaseService.messages.insertMessage).not.toHaveBeenCalled();
    expect(databaseService.upsertNodeAsync).not.toHaveBeenCalled();
    expect(databaseService.nodes.upsertNode).not.toHaveBeenCalled();
    expect(dataEventEmitter.emitNewMessage).not.toHaveBeenCalled();
    expect(mqttPacketLogService.logEnvelope).not.toHaveBeenCalled();
  });

  it('stores NODEINFO_APP through the repository, with no event and no new-node alert path', async () => {
    payload.value = { longName: 'Far Node', shortName: 'FAR', hwModel: 43 };
    const result = await ingestServiceEnvelope({
      sourceId: 'lookup',
      envelope: envelope(PortNum.NODEINFO_APP),
      lookupOnly: true,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(result.ingested).toBe(true);
    expect(databaseService.nodes.upsertNode).toHaveBeenCalledTimes(1);
    const [node, sourceId] = (databaseService.nodes.upsertNode as any).mock.calls[0];
    expect(sourceId).toBe('lookup');
    expect(node).toMatchObject({ nodeNum: NODE, longName: 'Far Node', shortName: 'FAR', sourceId: 'lookup' });
    // upsertNodeAsync is the path that raises "new node" alerts.
    expect(databaseService.upsertNodeAsync).not.toHaveBeenCalled();
    expect(databaseService.nodes.recordMqttConsent).not.toHaveBeenCalled();
    expect(dataEventEmitter.emitNodeBatchUpdate).not.toHaveBeenCalled();
    expect(mqttPacketLogService.logEnvelope).not.toHaveBeenCalled();
  });

  it('stores a MAP_REPORT_APP identity without its position, and announces nothing', async () => {
    payload.value = {
      longName: 'Mapped Node', shortName: 'MAP', hwModel: 43, role: 2, firmwareVersion: '2.7.4',
      latitudeI: 450000000, longitudeI: -750000000, positionPrecision: 13,
    };
    const env = envelope(PortNum.MAP_REPORT_APP);
    // Only a node's own report is used: sender == publishing gateway.
    env.gatewayId = '!' + NODE.toString(16).padStart(8, '0');
    const result = await ingestServiceEnvelope({ sourceId: 'lookup', envelope: env, lookupOnly: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(result).toEqual({ ingested: true, portnum: PortNum.MAP_REPORT_APP });
    expect(databaseService.nodes.upsertNode).toHaveBeenCalledTimes(1);
    const [node, sourceId] = (databaseService.nodes.upsertNode as any).mock.calls[0];
    expect(sourceId).toBe('lookup');
    expect(node).toMatchObject({ nodeNum: NODE, longName: 'Mapped Node', shortName: 'MAP', hwModel: 43, firmwareVersion: '2.7.4' });
    expect(node.latitude).toBeUndefined();
    expect(node.longitude).toBeUndefined();
    expect(databaseService.upsertNodeAsync).not.toHaveBeenCalled();
    expect(dataEventEmitter.emitNodeBatchUpdate).not.toHaveBeenCalled();
    expect(mqttPacketLogService.logEnvelope).not.toHaveBeenCalled();
  });

  it('leaves a normal source unchanged: NodeInfo goes through upsertNodeAsync and emits', async () => {
    payload.value = { longName: 'Near Node', shortName: 'NEAR' };
    const result = await ingestServiceEnvelope({ sourceId: 'normal', envelope: envelope(PortNum.NODEINFO_APP) });
    expect(result.ingested).toBe(true);
    expect(databaseService.upsertNodeAsync).toHaveBeenCalledTimes(1);
    expect(dataEventEmitter.emitNodeBatchUpdate).toHaveBeenCalledTimes(1);
    expect(mqttPacketLogService.logEnvelope).toHaveBeenCalledTimes(1);
  });

  describe('per-broker keys and duplicates (#6800 Phase 2B)', () => {
    const KEY = new Uint8Array(32).fill(7);
    const KEY_B64 = Buffer.from(KEY).toString('base64');
    const flush = () => new Promise((r) => setTimeout(r, 0));

    it('records the key under the broker the NodeInfo came from', async () => {
      payload.value = { longName: 'Far', shortName: 'FAR', publicKey: KEY };
      const result = await ingestServiceEnvelope({
        sourceId: 'lookup', envelope: envelope(PortNum.NODEINFO_APP), lookupOnly: true,
        lookupOnlyBroker: 'mqtt://a.example:1883',
      });
      await flush();
      expect(result.ingested).toBe(true);
      expect(databaseService.lookupOnlyNodeKeys.upsertKey).toHaveBeenCalledWith('lookup', NODE, 'mqtt://a.example:1883', KEY_B64);
    });

    it('records nothing for a keyless NodeInfo', async () => {
      payload.value = { longName: 'Far', shortName: 'FAR' };
      await ingestServiceEnvelope({
        sourceId: 'lookup', envelope: envelope(PortNum.NODEINFO_APP), lookupOnly: true,
        lookupOnlyBroker: 'mqtt://a.example:1883',
      });
      await flush();
      expect(databaseService.lookupOnlyNodeKeys.upsertKey).not.toHaveBeenCalled();
    });

    it('a duplicate NodeInfo stores nothing but still records its broker key', async () => {
      payload.value = { longName: 'Far', shortName: 'FAR', publicKey: KEY };
      const result = await ingestServiceEnvelope({
        sourceId: 'lookup', envelope: envelope(PortNum.NODEINFO_APP), lookupOnly: true,
        lookupOnlyBroker: 'mqtts://b.example:8883', lookupOnlyDuplicate: true,
      });
      await flush();
      expect(result).toEqual({ ingested: false, reason: 'duplicate', portnum: PortNum.NODEINFO_APP });
      expect(databaseService.nodes.upsertNode).not.toHaveBeenCalled();
      expect(databaseService.lookupOnlyNodeKeys.upsertKey).toHaveBeenCalledWith('lookup', NODE, 'mqtts://b.example:8883', KEY_B64);
    });

    it('a duplicate map report stores nothing', async () => {
      payload.value = { longName: 'Mapped', shortName: 'MAP' };
      const env = envelope(PortNum.MAP_REPORT_APP);
      env.gatewayId = '!' + NODE.toString(16).padStart(8, '0');
      const result = await ingestServiceEnvelope({
        sourceId: 'lookup', envelope: env, lookupOnly: true, lookupOnlyDuplicate: true,
      });
      await flush();
      expect(result).toEqual({ ingested: false, reason: 'duplicate', portnum: PortNum.MAP_REPORT_APP });
      expect(databaseService.nodes.upsertNode).not.toHaveBeenCalled();
    });
  });
});
