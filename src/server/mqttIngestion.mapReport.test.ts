/**
 * MAP_REPORT_APP ingest on MQTT sources (#6799).
 *
 * Real singleton DB (like mqttIngestion.distanceInline.test.ts); only the
 * protobuf decode is mocked, so the node merge rules run for real.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

vi.mock('./meshtasticProtobufService.js', () => ({
  default: {
    processPayload: vi.fn(() => null),
  },
}));

import { ingestServiceEnvelope, shouldApplyMapReportPosition } from './mqttIngestion.js';
import { nodeNumToId, type ServiceEnvelopeShape } from './mqttPacketFilter.js';
import databaseService from '../services/database.js';
import meshtasticProtobufService from './meshtasticProtobufService.js';
import { autoDeleteByDistanceService } from './services/autoDeleteByDistanceService.js';

const SRC = 'map-report-src';
const DIST_SRC = 'map-report-dist-src';
const MAP_REPORT_APP = 73;

function mapEnv(from: number, gateway = from, packetId = 0x5a5a0001): ServiceEnvelopeShape {
  return {
    channelId: '',
    gatewayId: nodeNumToId(gateway),
    packet: {
      id: packetId,
      from,
      to: 0xffffffff,
      channel: 0,
      decoded: { portnum: MAP_REPORT_APP, payload: new Uint8Array([0]) },
    },
  };
}

const REPORT = {
  longName: 'Map Gateway',
  shortName: 'MAPG',
  role: 2,
  hwModel: 43,
  firmwareVersion: '2.7.15.abc',
  latitudeI: 281_234_567,
  longitudeI: -816_543_210,
  altitude: 30,
  positionPrecision: 14,
};

function nextReport(report: Record<string, unknown>): void {
  (meshtasticProtobufService.processPayload as any).mockImplementationOnce(() => report);
}

describe('shouldApplyMapReportPosition (#6799)', () => {
  const now = 1_800_000_000_000;
  it('applies when nothing is stored', () => {
    expect(shouldApplyMapReportPosition(null, 14, now)).toBe(true);
    expect(shouldApplyMapReportPosition({ latitude: null, longitude: null }, 14, now)).toBe(true);
  });
  it('never coarsens a more precise stored fix', () => {
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: 32, positionTimestamp: now - 1e6 }, 14, now)).toBe(false);
  });
  it('treats a stored fix of unknown precision as full precision', () => {
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: null }, 14, now)).toBe(false);
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: null }, 32, now)).toBe(true);
  });
  it('replaces an equally coarse older fix', () => {
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: 14, positionTimestamp: now - 1000 }, 14, now)).toBe(true);
  });
  it('lets a newer stored fix win', () => {
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: 13, positionTimestamp: now + 1000 }, 14, now)).toBe(false);
  });
  it('replaces a precise fix more than 24 h older than the report', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: 32, positionTimestamp: now - day - 1 }, 14, now)).toBe(true);
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: 32, positionTimestamp: now - day + 1000 }, 14, now)).toBe(false);
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: 32, positionTimestamp: now - 2 * day }, undefined, now)).toBe(false);
  });
  it('never replaces a stored fix with a report of unknown precision', () => {
    expect(shouldApplyMapReportPosition({ latitude: 1, longitude: 2, positionPrecisionBits: 10 }, undefined, now)).toBe(false);
  });
});

describe('ingestServiceEnvelope — MAP_REPORT_APP (#6799)', () => {
  beforeAll(async () => {
    await databaseService.waitForReady();
    for (const [id, name] of [[SRC, 'Map Src'], [DIST_SRC, 'Map Dist Src']]) {
      await databaseService.sources.deleteSource(id).catch(() => {});
      await databaseService.sources.createSource({ id, name, type: 'mqtt_broker', config: {}, enabled: true });
    }
    await databaseService.settings.setSourceSettings(DIST_SRC, {
      autoDeleteByDistanceEnabled: 'true',
      autoDeleteByDistanceLat: '0',
      autoDeleteByDistanceLon: '0',
      autoDeleteByDistanceThresholdKm: '100',
      autoDeleteByDistanceAction: 'delete',
    });
  });

  afterAll(async () => {
    await databaseService.sources.deleteSource(SRC).catch(() => {});
    await databaseService.sources.deleteSource(DIST_SRC).catch(() => {});
  });

  beforeEach(() => {
    autoDeleteByDistanceService.clearInlineConfigCache(DIST_SRC);
  });

  it('fills names, role, hwModel, firmware and position for a new node', async () => {
    const NODE = 0x30000001;
    nextReport(REPORT);
    const result = await ingestServiceEnvelope({ sourceId: SRC, envelope: mapEnv(NODE) });
    expect(result).toEqual({ ingested: true, portnum: MAP_REPORT_APP });

    await vi.waitFor(async () => {
      const node = await databaseService.nodes.getNode(NODE, SRC);
      expect(node?.longName).toBe('Map Gateway');
      expect(node?.shortName).toBe('MAPG');
      expect(node?.role).toBe(2);
      expect(node?.hwModel).toBe(43);
      expect(node?.firmwareVersion).toBe('2.7.15.abc');
      expect(node?.latitude).toBeCloseTo(28.1234567, 6);
      expect(node?.longitude).toBeCloseTo(-81.654321, 6);
      expect(node?.positionPrecisionBits).toBe(14);
      expect(node?.viaMqtt).toBeTruthy();
    });
  });

  it('skips a map report forwarded by another gateway', async () => {
    const NODE = 0x30000002;
    nextReport(REPORT);
    const result = await ingestServiceEnvelope({ sourceId: SRC, envelope: mapEnv(NODE, 0x30009999) });
    expect(result.ingested).toBe(false);
    expect(result.reason).toBe('unsupported-portnum');
    expect(await databaseService.nodes.getNode(NODE, SRC)).toBeNull();
  });

  it('updates names but keeps a precise stored position', async () => {
    const NODE = 0x30000003;
    await databaseService.upsertNodeAsync({
      nodeNum: NODE, nodeId: nodeNumToId(NODE), longName: 'Old Name', shortName: 'OLD',
      latitude: 10.5, longitude: 20.5, positionPrecisionBits: 32, positionTimestamp: Date.now() - 3_600_000,
      lastHeard: Math.floor(Date.now() / 1000), createdAt: Date.now(), updatedAt: Date.now(),
    }, SRC);

    nextReport(REPORT);
    const result = await ingestServiceEnvelope({ sourceId: SRC, envelope: mapEnv(NODE) });
    expect(result.ingested).toBe(true);

    await vi.waitFor(async () => {
      const node = await databaseService.nodes.getNode(NODE, SRC);
      expect(node?.longName).toBe('Map Gateway');
      expect(node?.latitude).toBe(10.5);
      expect(node?.longitude).toBe(20.5);
      expect(node?.positionPrecisionBits).toBe(32);
    });
  });

  it('keeps a stored fix observed after the report', async () => {
    const NODE = 0x30000004;
    await databaseService.upsertNodeAsync({
      nodeNum: NODE, nodeId: nodeNumToId(NODE),
      latitude: 11.5, longitude: 21.5, positionPrecisionBits: 13, positionTimestamp: Date.now() + 60_000,
      lastHeard: Math.floor(Date.now() / 1000), createdAt: Date.now(), updatedAt: Date.now(),
    }, SRC);

    nextReport(REPORT);
    await ingestServiceEnvelope({ sourceId: SRC, envelope: mapEnv(NODE) });

    await vi.waitFor(async () => {
      const node = await databaseService.nodes.getNode(NODE, SRC);
      expect(node?.longName).toBe('Map Gateway');
      expect(node?.latitude).toBe(11.5);
      expect(node?.positionPrecisionBits).toBe(13);
    });
  });

  it('does not blank stored names with an empty report', async () => {
    const NODE = 0x30000005;
    await databaseService.upsertNodeAsync({
      nodeNum: NODE, nodeId: nodeNumToId(NODE), longName: 'Keep Me', shortName: 'KEEP', hwModel: 9,
      lastHeard: Math.floor(Date.now() / 1000), createdAt: Date.now(), updatedAt: Date.now(),
    }, SRC);

    nextReport({ longName: '', shortName: '', hwModel: 0, firmwareVersion: '', latitudeI: 0, longitudeI: 0 });
    const result = await ingestServiceEnvelope({ sourceId: SRC, envelope: mapEnv(NODE) });
    expect(result.ingested).toBe(true);

    await new Promise((r) => setTimeout(r, 50));
    const node = await databaseService.nodes.getNode(NODE, SRC);
    expect(node?.longName).toBe('Keep Me');
    expect(node?.shortName).toBe('KEEP');
    expect(node?.hwModel).toBe(9);
    expect(node?.latitude ?? null).toBeNull();
  });

  it('drops a map report from an ignored node', async () => {
    const NODE = 0x30000006;
    await databaseService.ignoredNodes.addIgnoredNodeAsync(NODE, SRC, nodeNumToId(NODE), 'Ignored', 'IGN');
    expect(databaseService.ignoredNodes.isIgnoredCached(NODE, SRC)).toBe(true);

    nextReport(REPORT);
    const result = await ingestServiceEnvelope({ sourceId: SRC, envelope: mapEnv(NODE) });
    expect(result.ingested).toBe(false);
    expect(result.reason).toBe('ignored');
    expect(await databaseService.nodes.getNode(NODE, SRC)).toBeNull();
  });

  it('applies inline distance auto-delete to the report position', async () => {
    const NODE = 0x30000007;
    nextReport(REPORT); // ~9000 km from (0,0), radius 100 km
    const result = await ingestServiceEnvelope({ sourceId: DIST_SRC, envelope: mapEnv(NODE) });
    expect(result.ingested).toBe(false);
    expect(result.reason).toBe('distance');
    expect(await databaseService.nodes.getNode(NODE, DIST_SRC)).toBeNull();
  });
});
