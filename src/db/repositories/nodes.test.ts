/**
 * Multi-Database Nodes Repository Tests
 *
 * Validates NodesRepository against SQLite, PostgreSQL, and MySQL backends
 * using the shared test factory from test-utils.ts.
 *
 * SQLite: always runs (in-memory)
 * PostgreSQL: requires test container on port 5433 (skipped if unavailable)
 * MySQL: requires test container on port 3307 (skipped if unavailable)
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { NodesRepository } from './nodes.js';
import { ALL_SOURCES } from './base.js';
import { createTestDb, type TestDb } from '../../server/test-helpers/testDb.js';
import {
  TestBackend,
  createPostgresBackend,
  createMysqlBackend,
  clearTable,
  postgresAvailable,
  mysqlAvailable,
} from './test-utils.js';

// DDL for non-SQLite backends (SQLite uses createTestDb() with the migration registry instead)
const POSTGRES_CREATE = `
  DROP TABLE IF EXISTS nodes CASCADE;
  CREATE TABLE nodes (
    "nodeNum" BIGINT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "longName" TEXT,
    "shortName" TEXT,
    "hwModel" INTEGER,
    "role" INTEGER,
    "hopsAway" INTEGER,
    "lastMessageHops" INTEGER,
    "viaMqtt" BOOLEAN DEFAULT FALSE,
    "transportMechanism" INTEGER,
    "transportLastRf" BIGINT,
    "transportLastMqtt" BIGINT,
    "transportLastUdp" BIGINT,
    "mqttOkToMqtt" BOOLEAN,
    "mqttOkToMqttAt" BIGINT,
    "rfDirectLastHeard" BIGINT,
    "macaddr" TEXT,
    "latitude" REAL,
    "longitude" REAL,
    "altitude" REAL,
    "batteryLevel" INTEGER,
    "voltage" REAL,
    "channelUtilization" REAL,
    "airUtilTx" REAL,
    "uptimeSeconds" BIGINT,
    "hasXeddsaSigned" BOOLEAN,
    "lastSignedAt" BIGINT,
    "lastHeard" BIGINT,
    "firstHeard" BIGINT,
    "snr" REAL,
    "rssi" INTEGER,
    "lastTracerouteRequest" BIGINT,
    "firmwareVersion" TEXT,
    "channel" INTEGER,
    "isFavorite" BOOLEAN DEFAULT FALSE,
    "favoriteLocked" BOOLEAN DEFAULT FALSE,
    "isIgnored" BOOLEAN DEFAULT FALSE,
    "mobile" INTEGER DEFAULT 0,
    "rebootCount" INTEGER,
    "publicKey" TEXT,
    "lastMeshReceivedKey" TEXT,
    "hasPKC" BOOLEAN,
    "lastPKIPacket" BIGINT,
    "keyIsLowEntropy" BOOLEAN,
    "duplicateKeyDetected" BOOLEAN,
    "keyMismatchDetected" BOOLEAN,
    "keySecurityIssueDetails" TEXT,
    "isExcessivePackets" BOOLEAN DEFAULT FALSE,
    "packetRatePerHour" INTEGER,
    "packetRateLastChecked" BIGINT,
    "isTimeOffsetIssue" BOOLEAN DEFAULT FALSE,
    "timeOffsetSeconds" INTEGER,
    "welcomedAt" BIGINT,
    "nodeStatus" TEXT,
    "nodeStatusUpdatedAt" BIGINT,
    "positionChannel" INTEGER,
    "positionPrecisionBits" INTEGER,
    "positionGpsAccuracy" REAL,
    "positionHdop" REAL,
    "positionTimestamp" BIGINT,
    "positionLocationSource" INTEGER,
    "positionOverrideEnabled" BOOLEAN DEFAULT FALSE,
    "latitudeOverride" REAL,
    "longitudeOverride" REAL,
    "altitudeOverride" REAL,
    "positionOverrideIsPrivate" BOOLEAN DEFAULT FALSE,
    "timezoneOverride" TEXT,
    "hideFromMap" BOOLEAN DEFAULT FALSE,
    "channelLocked" BOOLEAN DEFAULT FALSE,
    "notes" TEXT,
    "isUnmessagable" BOOLEAN DEFAULT FALSE,
    "isLicensed" BOOLEAN DEFAULT FALSE,
    "hasRemoteAdmin" BOOLEAN DEFAULT FALSE,
    "lastRemoteAdminCheck" BIGINT,
    "remoteAdminMetadata" TEXT,
    "lastTimeSync" BIGINT,
    "isStoreForwardServer" BOOLEAN DEFAULT FALSE,
    "importedAt" BIGINT,
    "likelyAircraft" BOOLEAN,
    "aircraftBasis" TEXT,
    "groundElevation" DOUBLE PRECISION,
    "heightAboveGround" DOUBLE PRECISION,
    "aircraftClassifiedAt" BIGINT,
    "aircraftAgedOutAt" BIGINT,
    "aircraftFixedAt" BIGINT,
    "aircraftFixedLatitude" DOUBLE PRECISION,
    "aircraftFixedLongitude" DOUBLE PRECISION,
    "aircraftManualMark" TEXT,
    "aircraftManualMarkAt" BIGINT,
    "aircraftManualMarkBy" INTEGER,
    "createdAt" BIGINT NOT NULL,
    "updatedAt" BIGINT NOT NULL,
    "sourceId" TEXT NOT NULL DEFAULT 'default',
    PRIMARY KEY ("nodeNum", "sourceId")
  )
`;

const MYSQL_CREATE = `
  DROP TABLE IF EXISTS nodes;
  CREATE TABLE nodes (
    nodeNum BIGINT NOT NULL,
    nodeId VARCHAR(255) NOT NULL,
    longName VARCHAR(255),
    shortName VARCHAR(255),
    hwModel INTEGER,
    \`role\` INTEGER,
    hopsAway INTEGER,
    lastMessageHops INTEGER,
    viaMqtt BOOLEAN DEFAULT FALSE,
    transportMechanism INTEGER,
    transportLastRf BIGINT,
    transportLastMqtt BIGINT,
    transportLastUdp BIGINT,
    mqttOkToMqtt BOOLEAN,
    mqttOkToMqttAt BIGINT,
    rfDirectLastHeard BIGINT,
    macaddr VARCHAR(255),
    latitude DOUBLE,
    longitude DOUBLE,
    altitude DOUBLE,
    batteryLevel INTEGER,
    voltage DOUBLE,
    channelUtilization DOUBLE,
    airUtilTx DOUBLE,
    uptimeSeconds BIGINT,
    hasXeddsaSigned BOOLEAN,
    lastSignedAt BIGINT,
    lastHeard BIGINT,
    firstHeard BIGINT,
    snr DOUBLE,
    rssi INTEGER,
    lastTracerouteRequest BIGINT,
    firmwareVersion VARCHAR(255),
    channel INTEGER,
    isFavorite BOOLEAN DEFAULT FALSE,
    favoriteLocked BOOLEAN DEFAULT FALSE,
    isIgnored BOOLEAN DEFAULT FALSE,
    mobile INTEGER DEFAULT 0,
    rebootCount INTEGER,
    publicKey TEXT,
    lastMeshReceivedKey TEXT,
    hasPKC BOOLEAN,
    lastPKIPacket BIGINT,
    keyIsLowEntropy BOOLEAN,
    duplicateKeyDetected BOOLEAN,
    keyMismatchDetected BOOLEAN,
    keySecurityIssueDetails TEXT,
    isExcessivePackets BOOLEAN DEFAULT FALSE,
    packetRatePerHour INTEGER,
    packetRateLastChecked BIGINT,
    isTimeOffsetIssue BOOLEAN DEFAULT FALSE,
    timeOffsetSeconds INTEGER,
    welcomedAt BIGINT,
    nodeStatus VARCHAR(80),
    nodeStatusUpdatedAt BIGINT,
    positionChannel INTEGER,
    positionPrecisionBits INTEGER,
    positionGpsAccuracy DOUBLE,
    positionHdop DOUBLE,
    positionTimestamp BIGINT,
    positionLocationSource INT,
    positionOverrideEnabled BOOLEAN DEFAULT FALSE,
    latitudeOverride DOUBLE,
    longitudeOverride DOUBLE,
    altitudeOverride DOUBLE,
    positionOverrideIsPrivate BOOLEAN DEFAULT FALSE,
    timezoneOverride VARCHAR(64),
    hideFromMap BOOLEAN DEFAULT FALSE,
    channelLocked BOOLEAN DEFAULT FALSE,
    notes VARCHAR(2000),
    isUnmessagable BOOLEAN DEFAULT FALSE,
    isLicensed BOOLEAN DEFAULT FALSE,
    hasRemoteAdmin BOOLEAN DEFAULT FALSE,
    lastRemoteAdminCheck BIGINT,
    remoteAdminMetadata TEXT,
    lastTimeSync BIGINT,
    isStoreForwardServer BOOLEAN DEFAULT FALSE,
    importedAt BIGINT,
    likelyAircraft BOOLEAN,
    aircraftBasis VARCHAR(8),
    groundElevation DOUBLE,
    heightAboveGround DOUBLE,
    aircraftClassifiedAt BIGINT,
    aircraftAgedOutAt BIGINT,
    aircraftFixedAt BIGINT,
    aircraftFixedLatitude DOUBLE,
    aircraftFixedLongitude DOUBLE,
    aircraftManualMark VARCHAR(16),
    aircraftManualMarkAt BIGINT,
    aircraftManualMarkBy INT,
    createdAt BIGINT NOT NULL,
    updatedAt BIGINT NOT NULL,
    sourceId VARCHAR(36) NOT NULL DEFAULT 'default',
    PRIMARY KEY (nodeNum, sourceId)
  )
`;

/**
 * Helper to create a minimal valid node for testing
 */
function makeNode(nodeNum: number, overrides: Record<string, any> = {}) {
  return {
    nodeNum,
    nodeId: `!${nodeNum.toString(16).padStart(8, '0')}`,
    longName: `Node ${nodeNum}`,
    shortName: `N${nodeNum}`,
    ...overrides,
  };
}

/**
 * Shared test suite that runs against any backend.
 */
function runNodesTests(getBackend: () => TestBackend) {
  let repo: NodesRepository;

  beforeEach(() => {
    const backend = getBackend();
    if (!backend.available) return;
    repo = new NodesRepository(backend.drizzleDb, backend.dbType);
  });

  // --- upsertNode ---

  it('keeps a verified signature through later unsigned upserts (#6950)', async () => {
    await repo.upsertNode(makeNode(695001, { lastHeard: 5000, hasXeddsaSigned: true, lastSignedAt: 5000 }));
    await repo.upsertNode(makeNode(695001, { lastHeard: 6000 }));
    await repo.upsertNode(makeNode(695002, { lastHeard: 100 }));
    const node = await repo.getNode(695001);
    expect([node?.hasXeddsaSigned, Number(node?.lastSignedAt)]).toEqual([true, 5000]);
    const rows = await repo.getFirmwareIdentityRows(1000, ALL_SOURCES);
    expect(rows.map((r: any) => [Number(r.nodeNum), r.hasXeddsaSigned])).toEqual([[695001, true]]);
  });

  it('upsertNode - inserts a new node', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(100));
    const node = await repo.getNode(100);
    expect(node).not.toBeNull();
    expect(node!.nodeNum).toBe(100);
    expect(node!.longName).toBe('Node 100');
    expect(node!.shortName).toBe('N100');
  });

  it('upsertNode - updates existing node', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(200, { longName: 'Original' }));
    await repo.upsertNode(makeNode(200, { longName: 'Updated' }));
    const node = await repo.getNode(200);
    expect(node).not.toBeNull();
    expect(node!.longName).toBe('Updated');
  });

  // #3684: isUnmessagable / isLicensed must round-trip through upsert + getNode
  it('upsertNode - persists isUnmessagable / isLicensed (#3684)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // Defaults to false when not supplied (insert path)
    await repo.upsertNode(makeNode(220));
    const defaulted = await repo.getNode(220);
    expect(defaulted).not.toBeNull();
    expect(Boolean(defaulted!.isUnmessagable)).toBe(false);
    expect(Boolean(defaulted!.isLicensed)).toBe(false);

    // Stored true on insert
    await repo.upsertNode(makeNode(221, { isUnmessagable: true, isLicensed: true }));
    const stored = await repo.getNode(221);
    expect(stored).not.toBeNull();
    expect(Boolean(stored!.isUnmessagable)).toBe(true);
    expect(Boolean(stored!.isLicensed)).toBe(true);

    // Updated on a subsequent upsert (update path)
    await repo.upsertNode(makeNode(221, { isUnmessagable: false, isLicensed: false }));
    const updated = await repo.getNode(221);
    expect(Boolean(updated!.isUnmessagable)).toBe(false);
    expect(Boolean(updated!.isLicensed)).toBe(false);
  });

  // #4818 Status Message: stored as a node attribute; set on insert/update,
  // cleared to null on an empty broadcast, preserved when a non-status upsert
  // omits it entirely.
  it('upsertNode - nodeStatus: insert, clear-on-empty, preserve-on-undefined (#4818)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // Insert path carries the status + timestamp.
    await repo.upsertNode(makeNode(230, { nodeStatus: 'On the trail', nodeStatusUpdatedAt: 1000 }));
    const inserted = await repo.getNode(230);
    expect(inserted!.nodeStatus).toBe('On the trail');
    expect(Number(inserted!.nodeStatusUpdatedAt)).toBe(1000);

    // A non-status upsert (no nodeStatus key) must PRESERVE the stored status.
    await repo.upsertNode(makeNode(230, { longName: 'Renamed' }));
    const preserved = await repo.getNode(230);
    expect(preserved!.longName).toBe('Renamed');
    expect(preserved!.nodeStatus).toBe('On the trail');

    // Update path overwrites with a new status.
    await repo.upsertNode(makeNode(230, { nodeStatus: 'Back at base', nodeStatusUpdatedAt: 2000 }));
    const updated = await repo.getNode(230);
    expect(updated!.nodeStatus).toBe('Back at base');
    expect(Number(updated!.nodeStatusUpdatedAt)).toBe(2000);

    // An empty status is a genuine CLEAR → null (matches the official clients).
    await repo.upsertNode(makeNode(230, { nodeStatus: '', nodeStatusUpdatedAt: 3000 }));
    const cleared = await repo.getNode(230);
    expect(cleared!.nodeStatus == null).toBe(true);
  });

  it('upsertNode - does NOT clobber learned name/macaddr/hwModel with blanks (#3505)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // Seed a fully-learned node.
    await repo.upsertNode(makeNode(210, {
      longName: 'Repeater North', shortName: 'RPTN', macaddr: 'aabbccddeeff', hwModel: 9,
    }));
    // A bare refresh reporting empty strings + hwModel 0 (UNSET) must preserve the
    // stored identity fields, not wipe them (the nameOrExisting guard on the async path).
    await repo.upsertNode(makeNode(210, {
      longName: '', shortName: '', macaddr: '', hwModel: 0,
    }));

    const node = await repo.getNode(210);
    expect(node).not.toBeNull();
    expect(node!.longName).toBe('Repeater North');
    expect(node!.shortName).toBe('RPTN');
    expect(node!.macaddr).toBe('aabbccddeeff');
    expect(node!.hwModel).toBe(9);
  });

  it('upsertNode - still writes a genuine numeric 0 (snr / batteryLevel) (#3505)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(211, { snr: 5, batteryLevel: 80 }));
    await repo.upsertNode(makeNode(211, { snr: 0, batteryLevel: 0 }));

    const node = await repo.getNode(211);
    expect(node).not.toBeNull();
    expect(node!.snr).toBe(0);
    expect(node!.batteryLevel).toBe(0);
  });

  it('upsertNode - falls back to nodeData.sourceId when sourceId arg omitted (issue #2902)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // Simulate the cached-node path used by setNodePositionOverride: the caller passes
    // a node object whose `sourceId` field is already set, but does NOT pass sourceId
    // as the second argument. Before the fix this silently fell back to 'default',
    // creating a stray row instead of updating the live-source row.
    const liveSource = 'live-src-uuid';
    const cachedNode = makeNode(250, {
      sourceId: liveSource,
      positionOverrideEnabled: true,
      latitudeOverride: 36.629,
      longitudeOverride: -87.387,
    });

    await repo.upsertNode(cachedNode); // intentionally no second arg

    const liveRow = await repo.getNode(250, liveSource);
    expect(liveRow).not.toBeNull();
    expect(liveRow!.positionOverrideEnabled).toBe(true);
    expect(liveRow!.latitudeOverride).toBeCloseTo(36.629);
    expect(liveRow!.longitudeOverride).toBeCloseTo(-87.387);

    // Crucially, no stray 'default' row should have been created.
    const defaultRow = await repo.getNode(250, 'default');
    expect(defaultRow).toBeNull();
  });

  it('upsertNode - ignores missing nodeNum or nodeId', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // Missing nodeNum
    await repo.upsertNode({ nodeId: '!abc' } as any);
    // Missing nodeId
    await repo.upsertNode({ nodeNum: 1 } as any);

    const count = await repo.getNodeCount(ALL_SOURCES);
    expect(count).toBe(0);
  });

  // --- getNode ---

  it('getNode - returns null for missing node', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const result = await repo.getNode(999999);
    expect(result).toBeNull();
  });

  // --- getNodeByNodeId ---

  it('getNodeByNodeId - finds node by hex ID string', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const nodeId = '!deadbeef';
    await repo.upsertNode(makeNode(300, { nodeId }));

    const result = await repo.getNodeByNodeId(nodeId);
    expect(result).not.toBeNull();
    expect(result!.nodeNum).toBe(300);
    expect(result!.nodeId).toBe(nodeId);
  });

  it('getNodeByNodeId - returns null for unknown nodeId', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const result = await repo.getNodeByNodeId('!00000000');
    expect(result).toBeNull();
  });

  // --- getNodesByNums ---

  it('getNodesByNums - returns map of matching nodes', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(400));
    await repo.upsertNode(makeNode(401));
    await repo.upsertNode(makeNode(402));

    const map = await repo.getNodesByNums([400, 402, 999]);
    expect(map.size).toBe(2);
    expect(map.has(400)).toBe(true);
    expect(map.has(402)).toBe(true);
    expect(map.has(999)).toBe(false);
  });

  it('getNodesByNums - returns empty map for empty input', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const map = await repo.getNodesByNums([]);
    expect(map.size).toBe(0);
  });

  it('getNodesByNums - scopes to sourceId when provided (#3780)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // Insert the same nodeNum under two sources with different transportMechanism values.
    await repo.upsertNode(makeNode(500, { sourceId: 'rf-source', transportMechanism: 1 }));
    await repo.upsertNode(makeNode(500, { sourceId: 'mqtt-source', transportMechanism: 5 }));

    const rfMap = await repo.getNodesByNums([500], 'rf-source');
    expect(rfMap.size).toBe(1);
    expect(rfMap.get(500)!.transportMechanism).toBe(1);

    const mqttMap = await repo.getNodesByNums([500], 'mqtt-source');
    expect(mqttMap.size).toBe(1);
    expect(mqttMap.get(500)!.transportMechanism).toBe(5);

    // Without sourceId, any matching row is returned (both sources present).
    const unscoped = await repo.getNodesByNums([500]);
    expect(unscoped.size).toBe(1); // at most one row per nodeNum in the result map
  });

  // --- getNodeNamesByNums ---
  // Added so the ok_to_mqtt violations report can label rows with names
  // instead of bare `!hex` ids.

  it('getNodeNamesByNums - returns names keyed by nodeNum', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(600, { sourceId: 'src-a', longName: 'Gateway One', shortName: 'GW1' }));
    await repo.upsertNode(makeNode(601, { sourceId: 'src-a', longName: 'Gateway Two', shortName: 'GW2' }));

    const map = await repo.getNodeNamesByNums([600, 601, 999], ['src-a']);
    expect(map.get(600)).toEqual({ longName: 'Gateway One', shortName: 'GW1' });
    expect(map.get(601)).toEqual({ longName: 'Gateway Two', shortName: 'GW2' });
    // A nodeNum with no row is simply absent — callers fall back to the id.
    expect(map.has(999)).toBe(false);
  });

  it('getNodeNamesByNums - never returns names from a source outside the given list', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // This is a permission boundary, not just a filter: the report scopes the
    // lookup to the caller's permitted sources, so a name from a source they
    // cannot see must not leak into the response.
    await repo.upsertNode(makeNode(610, { sourceId: 'permitted', longName: 'Visible Node', shortName: 'VIS' }));
    await repo.upsertNode(makeNode(611, { sourceId: 'forbidden', longName: 'Secret Node', shortName: 'SEC' }));

    const map = await repo.getNodeNamesByNums([610, 611], ['permitted']);
    expect(map.get(610)?.longName).toBe('Visible Node');
    expect(map.has(611)).toBe(false);
  });

  it('getNodeNamesByNums - prefers a source that actually has a name over one that does not', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // Same physical node heard on two sources; only one ever got NodeInfo.
    // Whichever row the query returns first, the named one must win, or the
    // report would show a bare id for a node it demonstrably knows.
    await repo.upsertNode(makeNode(620, { sourceId: 'src-a', longName: '', shortName: '' }));
    await repo.upsertNode(makeNode(620, { sourceId: 'src-b', longName: 'Named Here', shortName: 'NMD' }));

    const map = await repo.getNodeNamesByNums([620], ['src-a', 'src-b']);
    expect(map.get(620)?.longName).toBe('Named Here');
    expect(map.get(620)?.shortName).toBe('NMD');
  });

  it('getNodeNamesByNums - returns an empty map for empty inputs', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    expect((await repo.getNodeNamesByNums([], ['src-a'])).size).toBe(0);
    // No permitted sources must mean no lookup at all, not an unscoped one.
    expect((await repo.getNodeNamesByNums([600], [])).size).toBe(0);
  });

  it('getNodeNamesByNums - drops out-of-range nodeNums instead of failing the batch', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // One bad entry would otherwise fail the whole query against a PG/MySQL
    // bigint column (#3186) — the valid sibling must still come back.
    await repo.upsertNode(makeNode(630, { sourceId: 'src-a', longName: 'Fine Node', shortName: 'FINE' }));

    const map = await repo.getNodeNamesByNums([630, -1, 2 ** 33], ['src-a']);
    expect(map.get(630)?.longName).toBe('Fine Node');
  });

  // --- getLowBatteryMonitoredNodes ---

  it('getLowBatteryMonitoredNodes - returns only monitored nodes below threshold, excluding 101 and nulls', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const low = makeNode(500, { batteryLevel: 8 });    // below threshold → included
    const mid = makeNode(501, { batteryLevel: 50 });   // above threshold → excluded
    const powered = makeNode(502, { batteryLevel: 101 }); // externally powered → excluded
    const unknown = makeNode(503, { batteryLevel: null }); // no reading → excluded
    const notMonitored = makeNode(504, { batteryLevel: 5 }); // low but not in list → excluded
    await repo.upsertNode(low);
    await repo.upsertNode(mid);
    await repo.upsertNode(powered);
    await repo.upsertNode(unknown);
    await repo.upsertNode(notMonitored);

    const monitored = [low.nodeId, mid.nodeId, powered.nodeId, unknown.nodeId];
    const result = await repo.getLowBatteryMonitoredNodes(monitored, 20, 'default');

    const ids = result.map((r) => r.nodeId);
    expect(ids).toEqual([low.nodeId]);
    expect(result[0].batteryLevel).toBe(8);
    expect(typeof result[0].nodeNum).toBe('number');
  });

  it('getLowBatteryMonitoredNodes - returns empty array for empty node list', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const result = await repo.getLowBatteryMonitoredNodes([], 20, 'default');
    expect(result).toEqual([]);
  });

  // --- getAllNodes / getNodeCount ---

  it('getAllNodes - returns all inserted nodes', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(500));
    await repo.upsertNode(makeNode(501));
    await repo.upsertNode(makeNode(502));

    const all = await repo.getAllNodes(ALL_SOURCES);
    expect(all.length).toBe(3);
  });

  it('getAllNodes - omitColumns leaves those columns out and keeps the rest', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(510, { macaddr: 'AA:BB:CC:DD:EE:FF', longName: 'Slim' }));
    const full = (await repo.getAllNodes(ALL_SOURCES)) as Array<Record<string, unknown>>;
    const slim = (await repo.getAllNodes(ALL_SOURCES, { omitColumns: ['macaddr', 'updatedAt'] })) as Array<Record<string, unknown>>;

    expect(slim).toHaveLength(1);
    expect(full[0]).toHaveProperty('macaddr', 'AA:BB:CC:DD:EE:FF');
    expect(slim[0]).not.toHaveProperty('macaddr');
    expect(slim[0]).not.toHaveProperty('updatedAt');
    const { macaddr: _m, updatedAt: _u, ...rest } = full[0];
    expect(slim[0]).toEqual(rest);
  });

  it('getAllNodes / getActiveNodes - a list of sources reads those sources only; an empty list reads none', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    await repo.upsertNode(makeNode(520, { lastHeard: nowSec }), 'src-list-a');
    await repo.upsertNode(makeNode(520, { lastHeard: nowSec }), 'src-list-b');
    await repo.upsertNode(makeNode(521, { lastHeard: nowSec }), 'src-list-b');
    await repo.upsertNode(makeNode(522, { lastHeard: nowSec }), 'src-list-c');

    const key = (n: { nodeNum: number; sourceId?: string | null }) => `${n.sourceId}:${n.nodeNum}`;
    const ac = (await repo.getAllNodes(['src-list-a', 'src-list-c'])) as Array<{ nodeNum: number; sourceId?: string }>;
    expect(ac.map(key).sort()).toEqual(['src-list-a:520', 'src-list-c:522']);
    expect(await repo.getAllNodes([])).toEqual([]);
    expect((await repo.getAllNodes('src-list-b')).length).toBe(2);

    const active = (await repo.getActiveNodes(7, ['src-list-b'])) as Array<{ nodeNum: number; sourceId?: string }>;
    expect(active.map(key).sort()).toEqual(['src-list-b:520', 'src-list-b:521']);
    expect(await repo.getActiveNodes(7, [])).toEqual([]);
    expect((await repo.getActiveNodes(7, ALL_SOURCES)).length).toBe(4);
    await expect(repo.getAllNodes(['src-list-a', ''])).rejects.toThrow(/non-empty string/);
  });

  it('getNodeVisibilityAcrossSources - one row per source holding the node, with its channel and privacy there', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // High-bit nodeNum: BIGINT on PostgreSQL/MySQL.
    const big = 0xfeedbeef;
    await repo.upsertNode(makeNode(big, { channel: 0 }), 'src-vis-a');
    await repo.upsertNode(
      makeNode(big, { channel: 3, positionOverrideEnabled: true, latitudeOverride: 1, longitudeOverride: 2, positionOverrideIsPrivate: true }),
      'src-vis-b',
    );
    await repo.upsertNode(makeNode(531, { channel: 5 }), 'src-vis-b');

    const rows = (await repo.getNodeVisibilityAcrossSources(big)).sort((x, y) => x.sourceId.localeCompare(y.sourceId));
    expect(rows).toEqual([
      { sourceId: 'src-vis-a', channel: 0, positionOverrideIsPrivate: false },
      { sourceId: 'src-vis-b', channel: 3, positionOverrideIsPrivate: true },
    ]);
    expect(await repo.getNodeVisibilityAcrossSources(999999)).toEqual([]);
  });

  it('getNodeViewFacts - the channel and privacy of one node on ONE source', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // High-bit nodeNum: BIGINT on PostgreSQL/MySQL.
    const big = 0xfeedbee0;
    await repo.upsertNode(makeNode(big, { channel: 0 }), 'src-facts-a');
    await repo.upsertNode(
      makeNode(big, { channel: 3, positionOverrideEnabled: true, latitudeOverride: 1, longitudeOverride: 2, positionOverrideIsPrivate: true }),
      'src-facts-b',
    );

    expect(await repo.getNodeViewFacts(big, 'src-facts-a')).toEqual({ channel: 0, positionOverrideIsPrivate: false });
    expect(await repo.getNodeViewFacts(big, 'src-facts-b')).toEqual({ channel: 3, positionOverrideIsPrivate: true });
    // Never another source's row, and null for a node the source does not hold.
    expect(await repo.getNodeViewFacts(big, 'src-facts-c')).toBeNull();
    expect(await repo.getNodeViewFacts(531531, 'src-facts-a')).toBeNull();
    expect(await repo.getNodeViewFacts(-1, 'src-facts-a')).toBeNull();
  });

  it('setNodeTimezoneOverride - source-scoped, and packet upserts never clear it (#6523)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const big = 0xfeedbee1;
    await repo.upsertNode(makeNode(big, { channel: 0 }), 'src-tz-a');
    await repo.upsertNode(makeNode(big, { channel: 0 }), 'src-tz-b');

    expect(await repo.setNodeTimezoneOverride(big, 'src-tz-a', 'America/Chicago')).toBe(true);
    expect((await repo.getNode(big, 'src-tz-a'))?.timezoneOverride).toBe('America/Chicago');
    expect((await repo.getNode(big, 'src-tz-b'))?.timezoneOverride ?? null).toBeNull();
    // No row on this source: nothing written.
    expect(await repo.setNodeTimezoneOverride(big, 'src-tz-c', 'Europe/Paris')).toBe(false);

    // A packet-driven upsert, including one that spreads a stored row back in
    // with the key nulled, keeps the override.
    await repo.upsertNode(makeNode(big, { latitude: 10, longitude: 20, longName: 'Moved' }), 'src-tz-a');
    expect((await repo.getNode(big, 'src-tz-a'))?.longName).toBe('Moved');
    await repo.upsertNode({ ...makeNode(big), timezoneOverride: null } as never, 'src-tz-a');
    expect((await repo.getNode(big, 'src-tz-a'))?.timezoneOverride).toBe('America/Chicago');

    expect(await repo.setNodeTimezoneOverride(big, 'src-tz-a', null)).toBe(true);
    expect((await repo.getNode(big, 'src-tz-a'))?.timezoneOverride ?? null).toBeNull();
  });

  it('getHeardNodes - every heard node regardless of age, source-scoped, skips never-heard rows (#5376)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    await repo.upsertNode(makeNode(510, { lastHeard: nowSec - 60 }), 'src-heard-a');
    await repo.upsertNode(makeNode(511, { lastHeard: nowSec - 400 * 24 * 3600 }), 'src-heard-a');
    await repo.upsertNode(makeNode(512), 'src-heard-a'); // never heard: placeholder row
    await repo.upsertNode(makeNode(513, { lastHeard: nowSec }), 'src-heard-b');

    const heard = await repo.getHeardNodes('src-heard-a');
    // Most recently heard first; the 400-day-old node is kept; 512 and the
    // other source's node are not.
    expect(heard.map((n) => Number(n.nodeNum))).toEqual([510, 511]);
  });

  it('getNodeCount - returns correct count', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    expect(await repo.getNodeCount(ALL_SOURCES)).toBe(0);

    await repo.upsertNode(makeNode(600));
    await repo.upsertNode(makeNode(601));
    expect(await repo.getNodeCount(ALL_SOURCES)).toBe(2);
  });

  it('getDistinctNodeCount - dedupes nodes shared across sources (issue #2805)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    expect(await repo.getDistinctNodeCount(['src-a', 'src-b'])).toBe(0);

    // Two sources with one node in common (610) — distinct count must be 3,
    // not 4. The previous Unified card formula summed per-source counts and
    // would have returned 4 here.
    await repo.upsertNode(makeNode(610), 'src-a');
    await repo.upsertNode(makeNode(611), 'src-a');
    await repo.upsertNode(makeNode(610), 'src-b');
    await repo.upsertNode(makeNode(612), 'src-b');

    expect(await repo.getDistinctNodeCount(['src-a'])).toBe(2);
    expect(await repo.getDistinctNodeCount(['src-b'])).toBe(2);
    expect(await repo.getDistinctNodeCount(['src-a', 'src-b'])).toBe(3);
  });

  it('getDistinctNodeCount - returns 0 for empty source list', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }
    expect(await repo.getDistinctNodeCount([])).toBe(0);
  });

  // --- updateNodeSecurityFlags ---

  it('updateNodeSecurityFlags - sets duplicate key flag and details', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(700), 'test-src');
    await repo.updateNodeSecurityFlags(700, true, 'Key shared with Node 701', 'test-src');

    const node = await repo.getNode(700, 'test-src');
    expect(node).not.toBeNull();
    expect(node!.duplicateKeyDetected).toBe(true);
    expect(node!.keySecurityIssueDetails).toBe('Key shared with Node 701');
  });

  it('updateNodeSecurityFlags - clears details when not provided', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(701), 'test-src');
    await repo.updateNodeSecurityFlags(701, true, 'Some details', 'test-src');
    await repo.updateNodeSecurityFlags(701, false, undefined, 'test-src');

    const node = await repo.getNode(701, 'test-src');
    expect(node!.duplicateKeyDetected).toBe(false);
    expect(node!.keySecurityIssueDetails).toBeNull();
  });

  // --- updateNodeLowEntropyFlag ---

  it('updateNodeLowEntropyFlag - sets low entropy flag', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(710), 'test-src');
    await repo.updateNodeLowEntropyFlag(710, true, 'Known low-entropy key', 'test-src');

    const node = await repo.getNode(710, 'test-src');
    expect(node!.keyIsLowEntropy).toBe(true);
    expect(node!.keySecurityIssueDetails).toBe('Known low-entropy key');
  });

  it('upsertNode - a NodeInfo does not wipe the reason for a duplicate-key flag (#6922)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }
    const shared = 'Key shared with nodes: 713';
    const details = async () => (await repo.getNode(712, 'test-src'))!.keySecurityIssueDetails;
    await repo.upsertNode(makeNode(712), 'test-src');
    await repo.updateNodeSecurityFlags(712, true, shared, 'test-src');

    // What ingest writes for every NodeInfo with a healthy key.
    await repo.upsertNode({ ...makeNode(712), keyIsLowEntropy: false, keySecurityIssueDetails: null }, 'test-src');
    expect(await details()).toBe(shared);

    // A mismatch adds its text; resolving it takes only that text away.
    await repo.upsertNode({ ...makeNode(712), keyMismatchDetected: true, keySecurityIssueDetails: 'Key mismatch: x' }, 'test-src');
    expect(await details()).toBe(`Key mismatch: x; ${shared}`);
    await repo.upsertNode({ ...makeNode(712), keyMismatchDetected: false, keySecurityIssueDetails: null }, 'test-src');
    expect(await details()).toBe(shared);

    // Once the scan clears the flag, nothing is kept.
    await repo.updateNodeSecurityFlags(712, false, undefined, 'test-src');
    await repo.upsertNode({ ...makeNode(712), keySecurityIssueDetails: null }, 'test-src');
    expect(await details()).toBeNull();
  });

  it('updateNodeLowEntropyFlag - does nothing for nonexistent node', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // Should not throw
    await repo.updateNodeLowEntropyFlag(99999, true, 'details', 'test-src');
    const node = await repo.getNode(99999, 'test-src');
    expect(node).toBeNull();
  });

  // --- setNodeFavorite ---

  it('setNodeFavorite - toggles favorite status', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(800), 'default');

    await repo.setNodeFavorite(800, true, 'default');
    let node = await repo.getNode(800);
    expect(node!.isFavorite).toBe(true);

    await repo.setNodeFavorite(800, false, 'default');
    node = await repo.getNode(800);
    expect(node!.isFavorite).toBe(false);
  });

  it('setNodeFavorite - also sets favoriteLocked when provided', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(801), 'default');
    await repo.setNodeFavorite(801, true, 'default', true);

    const node = await repo.getNode(801);
    expect(node!.isFavorite).toBe(true);
    expect(node!.favoriteLocked).toBe(true);
  });

  it('upsertNode - preserves isFavorite when favoriteLocked=true (regression #2743)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(802), 'default');
    await repo.setNodeFavorite(802, true, 'default', true);

    // Simulate a NodeInfo sync from the device reporting isFavorite=false
    await repo.upsertNode({ ...makeNode(802), isFavorite: false }, 'default');

    const node = await repo.getNode(802);
    expect(node!.isFavorite).toBe(true);
    expect(node!.favoriteLocked).toBe(true);
  });

  it('upsertNode - allows isFavorite change when favoriteLocked=false', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(803), 'default');
    await repo.setNodeFavorite(803, true, 'default', false);

    await repo.upsertNode({ ...makeNode(803), isFavorite: false }, 'default');

    const node = await repo.getNode(803);
    expect(node!.isFavorite).toBe(false);
  });

  it('upsertNode - preserves positionOverride columns across updates (regression #2743)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode({
      ...makeNode(804),
      positionOverrideEnabled: true,
      latitudeOverride: 12.34,
      longitudeOverride: 56.78,
      altitudeOverride: 100,
      positionOverrideIsPrivate: false,
    } as any, 'default');

    // Simulate a mesh position packet that updates raw lat/lon but carries no override fields
    await repo.upsertNode({
      ...makeNode(804),
      latitude: 1.0,
      longitude: 2.0,
      altitude: 50,
    }, 'default');

    const node = await repo.getNode(804) as any;
    expect(node!.positionOverrideEnabled).toBe(true);
    expect(Number(node!.latitudeOverride)).toBeCloseTo(12.34);
    expect(Number(node!.longitudeOverride)).toBeCloseTo(56.78);
    expect(Number(node!.altitudeOverride)).toBe(100);
  });

  // --- hideFromMap (#3549) ---

  it('upsertNode - round-trips and preserves hideFromMap across packet updates (#3549)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    // User toggles "Hide from Map" on
    await repo.upsertNode({
      ...makeNode(808),
      hideFromMap: true,
    } as any, 'default');

    let node = await repo.getNode(808) as any;
    expect(Boolean(node!.hideFromMap)).toBe(true);

    // A later mesh packet updates position but carries no hideFromMap field —
    // the user's toggle must survive the packet-driven upsert.
    await repo.upsertNode({
      ...makeNode(808),
      latitude: 1.0,
      longitude: 2.0,
    }, 'default');

    node = await repo.getNode(808) as any;
    expect(Boolean(node!.hideFromMap)).toBe(true);
  });

  it('upsertNode - hideFromMap is per-source isolated (#3549)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode({ ...makeNode(809), hideFromMap: true } as any, 'source-a');
    await repo.upsertNode({ ...makeNode(809), hideFromMap: false } as any, 'source-b');

    const inA = await repo.getNode(809, 'source-a') as any;
    const inB = await repo.getNode(809, 'source-b') as any;
    expect(Boolean(inA!.hideFromMap)).toBe(true);
    expect(Boolean(inB!.hideFromMap)).toBe(false);
  });

  // --- notes (#3921) ---

  it('setNodeNotes - sets and clears the free-text note', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(820), 'default');

    await repo.setNodeNotes(820, 'Solar repeater on the hill', 'default');
    let node = await repo.getNode(820) as any;
    expect(node!.notes).toBe('Solar repeater on the hill');

    // Empty string clears the note
    await repo.setNodeNotes(820, '', 'default');
    node = await repo.getNode(820) as any;
    expect(node!.notes).toBe('');
  });

  it('setNodeNotes - is per-source isolated (#3921)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(821), 'source-a');
    await repo.upsertNode(makeNode(821), 'source-b');

    await repo.setNodeNotes(821, 'note for A', 'source-a');

    const inA = await repo.getNode(821, 'source-a') as any;
    const inB = await repo.getNode(821, 'source-b') as any;
    expect(inA!.notes).toBe('note for A');
    // Source B must be untouched (null / no note)
    expect(inB!.notes ?? null).toBeNull();
  });

  it('upsertNode - preserves notes across packet-driven updates (#3921)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(822), 'default');
    await repo.setNodeNotes(822, 'keep me', 'default');

    // A later mesh packet updates position but carries no notes field —
    // the user's note must survive the packet-driven upsert.
    await repo.upsertNode({
      ...makeNode(822),
      latitude: 1.0,
      longitude: 2.0,
    }, 'default');

    const node = await repo.getNode(822) as any;
    expect(node!.notes).toBe('keep me');
  });

  // --- setNodeIgnored ---

  it('setNodeIgnored - toggles ignored status', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(900), 'default');

    await repo.setNodeIgnored(900, true, 'default');
    let node = await repo.getNode(900);
    expect(node!.isIgnored).toBe(true);

    await repo.setNodeIgnored(900, false, 'default');
    node = await repo.getNode(900);
    expect(node!.isIgnored).toBe(false);
  });

  // --- deleteNodeRecord ---

  it('deleteNodeRecord - deletes existing node and returns true', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(1000), 'default');
    const deleted = await repo.deleteNodeRecord(1000, 'default');
    expect(deleted).toBe(true);
    expect(await repo.getNode(1000)).toBeNull();
  });

  it('deleteNodeRecord - returns false for nonexistent node', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const deleted = await repo.deleteNodeRecord(99999, 'default');
    expect(deleted).toBe(false);
  });

  // --- cleanupInactiveNodes ---

  it('cleanupInactiveNodes - removes old nodes, keeps recent and ignored', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const now = Date.now();
    // Old node (lastHeard far in the past - cleanupInactiveNodes uses millisecond cutoff via this.now())
    const oldTime = now - (60 * 24 * 60 * 60 * 1000); // 60 days ago in ms
    await repo.upsertNode(makeNode(1100, { lastHeard: oldTime }), 'default');

    // Recent node
    const recentTime = now - (1 * 24 * 60 * 60 * 1000); // 1 day ago in ms
    await repo.upsertNode(makeNode(1101, { lastHeard: recentTime }), 'default');

    // Old but ignored node (should NOT be deleted)
    await repo.upsertNode(makeNode(1102, { lastHeard: oldTime }), 'default');
    await repo.setNodeIgnored(1102, true, 'default');

    // Node with null lastHeard (should be deleted)
    await repo.upsertNode(makeNode(1103), 'default');

    const deletedCount = await repo.cleanupInactiveNodes(30);
    // Should delete node 1100 (old) and 1103 (null lastHeard), keep 1101 (recent) and 1102 (ignored)
    expect(deletedCount).toBe(2);
    expect(await repo.getNode(1100)).toBeNull();
    expect(await repo.getNode(1101)).not.toBeNull();
    expect(await repo.getNode(1102)).not.toBeNull();
    expect(await repo.getNode(1103)).toBeNull();
  });

  // --- markAllNodesAsWelcomed ---

  it('markAllNodesAsWelcomed - sets welcomedAt for all unwelcomed nodes', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(1200));
    await repo.upsertNode(makeNode(1201));
    // Pre-welcomed node
    await repo.upsertNode(makeNode(1202, { welcomedAt: Date.now() }));

    const count = await repo.markAllNodesAsWelcomed();
    // Only 1200 and 1201 were unwelcomed
    expect(count).toBe(2);

    const node1200 = await repo.getNode(1200);
    expect(node1200!.welcomedAt).not.toBeNull();
    const node1202 = await repo.getNode(1202);
    expect(node1202!.welcomedAt).not.toBeNull();
  });

  // --- markNodeAsWelcomedIfNotAlready ---

  it('markNodeAsWelcomedIfNotAlready - welcomes unwelcomed node', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const nodeId = '!00001300';
    await repo.upsertNode(makeNode(1300, { nodeId }), 'test-src');

    const result = await repo.markNodeAsWelcomedIfNotAlready(1300, nodeId, 'test-src');
    expect(result).toBe(true);

    const node = await repo.getNode(1300, 'test-src');
    expect(node!.welcomedAt).not.toBeNull();
  });

  it('markNodeAsWelcomedIfNotAlready - returns false for already welcomed node', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const nodeId = '!00001301';
    await repo.upsertNode(makeNode(1301, { nodeId, welcomedAt: Date.now() }), 'test-src');

    const result = await repo.markNodeAsWelcomedIfNotAlready(1301, nodeId, 'test-src');
    expect(result).toBe(false);
  });

  // --- deleteAllNodes ---

  it('deleteAllNodes - removes all nodes and returns count', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(1400));
    await repo.upsertNode(makeNode(1401));
    await repo.upsertNode(makeNode(1402));

    const count = await repo.deleteAllNodes();
    expect(count).toBe(3);
    expect(await repo.getNodeCount(ALL_SOURCES)).toBe(0);
  });

  // --- updateNodeMessageHops ---

  it('updateNodeMessageHops - sets lastMessageHops', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(1500), 'test-src');
    await repo.updateNodeMessageHops(1500, 3, 'test-src');

    const node = await repo.getNode(1500, 'test-src');
    expect(node!.lastMessageHops).toBe(3);
  });

  // --- setNodeHideFromMapAllSourcesAsync (#4137) ---

  it('setNodeHideFromMapAllSourcesAsync - sets hideFromMap on every source row for the nodeNum', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(1600, { hideFromMap: true }), 'src-a');
    await repo.upsertNode(makeNode(1600, { hideFromMap: false }), 'src-b');

    const affected = await repo.setNodeHideFromMapAllSourcesAsync(1600, false);
    expect(affected).toBe(2);

    const nodeA = await repo.getNode(1600, 'src-a');
    const nodeB = await repo.getNode(1600, 'src-b');
    expect(nodeA!.hideFromMap).toBe(false);
    expect(nodeB!.hideFromMap).toBe(false);
  });

  it('setNodeHideFromMapAllSourcesAsync - only touches rows for the target nodeNum (per-source isolation)', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(1601, { hideFromMap: false }), 'src-a');
    await repo.upsertNode(makeNode(1602, { hideFromMap: false }), 'src-a');

    const affected = await repo.setNodeHideFromMapAllSourcesAsync(1601, true);
    expect(affected).toBe(1);

    const node1601 = await repo.getNode(1601, 'src-a');
    const node1602 = await repo.getNode(1602, 'src-a');
    expect(node1601!.hideFromMap).toBe(true);
    expect(node1602!.hideFromMap).toBe(false);
  });

  it('setNodeHideFromMapAllSourcesAsync - returns 0 for a nodeNum with no rows', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const affected = await repo.setNodeHideFromMapAllSourcesAsync(999999, true);
    expect(affected).toBe(0);
  });

  // --- getNodesWithPublicKeys ---

  it('getNodesWithPublicKeys - returns only nodes with non-empty publicKey', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(1600, { publicKey: 'abc123' }));
    await repo.upsertNode(makeNode(1601, { publicKey: '' }));
    await repo.upsertNode(makeNode(1602)); // null publicKey

    const result = await repo.getNodesWithPublicKeys(ALL_SOURCES);
    expect(result.length).toBe(1);
    expect(Number(result[0].nodeNum)).toBe(1600);
    expect(result[0].publicKey).toBe('abc123');
  });

  // --- upsertNode with position data ---

  it('upsertNode - stores and retrieves position data', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(1700, {
      latitude: 40.7128,
      longitude: -74.006,
      altitude: 10.5,
    }));

    const node = await repo.getNode(1700);
    expect(node).not.toBeNull();
    expect(node!.latitude).toBeCloseTo(40.7128, 3);
    expect(node!.longitude).toBeCloseTo(-74.006, 3);
    expect(node!.altitude).toBeCloseTo(10.5, 1);
  });

  // --- Large nodeNum (unsigned 32-bit) ---

  it('upsertNode - handles large unsigned 32-bit nodeNum', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const largeNum = 4294967295; // max unsigned 32-bit
    await repo.upsertNode(makeNode(largeNum));

    const node = await repo.getNode(largeNum);
    expect(node).not.toBeNull();
    expect(node!.nodeNum).toBe(largeNum);
  });

  // --- Cache hook (regression for issue #2858) ---
  // PG/MySQL only — SQLite paths skip the hook by design (no in-memory cache).

  it('cache hook - upsertNode notifies setNode for PG/MySQL', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    const calls: Array<{ method: string; nodeNum: number; sourceId?: string; node: any | null }> = [];
    repo.setCacheHook({
      setNode: (nodeNum, sourceId, node) => calls.push({ method: 'setNode', nodeNum, sourceId, node }),
      setNodeAcrossSources: (nodeNum, nodes) => calls.push({ method: 'setNodeAcrossSources', nodeNum, node: nodes }),
      setNodeByNodeId: (_nodeId, nodes) => calls.push({ method: 'setNodeByNodeId', nodeNum: -1, node: nodes }),
      clear: () => calls.push({ method: 'clear', nodeNum: -1, node: null }),
    });

    await repo.upsertNode(makeNode(2000), 'src-A');

    if (backend.dbType === 'sqlite') {
      // SQLite skips the hook by design — cache is PG/MySQL-only.
      expect(calls.length).toBe(0);
    } else {
      const setCall = calls.find(c => c.method === 'setNode' && c.nodeNum === 2000);
      expect(setCall).toBeDefined();
      expect(setCall!.sourceId).toBe('src-A');
      expect(setCall!.node).not.toBeNull();
      expect(setCall!.node.nodeNum).toBe(2000);
      expect(setCall!.node.longName).toBe('Node 2000');
    }
  });

  it('cache hook - deleteNodeRecord notifies setNode with null', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(2100), 'src-A');

    const calls: Array<{ nodeNum: number; sourceId: string; node: any | null }> = [];
    repo.setCacheHook({
      setNode: (nodeNum, sourceId, node) => calls.push({ nodeNum, sourceId, node }),
      setNodeAcrossSources: () => {},
      setNodeByNodeId: () => {},
      clear: () => {},
    });

    const removed = await repo.deleteNodeRecord(2100, 'src-A');
    expect(removed).toBe(true);

    if (backend.dbType === 'sqlite') {
      expect(calls.length).toBe(0);
    } else {
      const removalCall = calls.find(c => c.nodeNum === 2100 && c.node === null);
      expect(removalCall).toBeDefined();
      expect(removalCall!.sourceId).toBe('src-A');
    }
  });

  it('cache hook - setNodeFavorite notifies setNode with refreshed row (PG/MySQL only)', async () => {
    const backend = getBackend();
    if (!backend.available || backend.dbType === 'sqlite') {
      console.log(`⚠ Skipped: SQLite skips cache hook (PG/MySQL only feature)`);
      return;
    }

    await repo.upsertNode(makeNode(2200), 'src-A');

    const calls: any[] = [];
    repo.setCacheHook({
      setNode: (nodeNum, sourceId, node) => calls.push({ nodeNum, sourceId, node }),
      setNodeAcrossSources: () => {},
      setNodeByNodeId: () => {},
      clear: () => {},
    });

    await repo.setNodeFavorite(2200, true, 'src-A');

    expect(calls.length).toBeGreaterThan(0);
    const fav = calls.find(c => c.nodeNum === 2200);
    expect(fav).toBeDefined();
    expect(fav.node).not.toBeNull();
    expect(fav.node.isFavorite).toBe(true);
  });

  it('cache hook - deleteAllNodes triggers clear', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }

    await repo.upsertNode(makeNode(2300), 'src-A');

    let cleared = 0;
    repo.setCacheHook({
      setNode: () => {},
      setNodeAcrossSources: () => {},
      setNodeByNodeId: () => {},
      clear: () => { cleared++; },
    });

    await repo.deleteAllNodes();

    if (backend.dbType === 'sqlite') {
      expect(cleared).toBe(0);
    } else {
      expect(cleared).toBe(1);
    }
  });

  // --- getAllNodes liveAcross / countNodesByChannel (dashboard age cut in SQL) ---

  it('getAllNodes liveAcross - keeps every row of a node with a live row in any listed source', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const fresh = now - 60;
    const stale = now - 100 * 3600;
    const minLastHeard = now - 48 * 3600;
    const seed: Array<[number, string, Record<string, any>]> = [
      [1, 'sA', { lastHeard: fresh }],
      [2, 'sA', { lastHeard: stale }], // live through sB
      [2, 'sB', { lastHeard: fresh }],
      [3, 'sA', { lastHeard: stale }],
      [4, 'sA', { lastHeard: stale, isFavorite: true }],
      [5, 'sA', { lastHeard: stale }], // aged-out aircraft, below
      [6, 'sA', { lastHeard: stale }], // in keepNodeNums
      [7, 'sA', {}], // never heard
      [8, 'sA', { lastHeard: stale }], // live only in sC, which is not listed
      [8, 'sC', { lastHeard: fresh }],
      [9, 'sA', { lastHeard: minLastHeard }], // exactly on the cutoff
    ];
    for (const [num, sourceId, extra] of seed) {
      await repo.upsertNode(makeNode(num, { sourceId, ...extra }));
    }
    await repo.markAircraftAgedOut(5, 'sA', Date.now());

    const live = await repo.getAllNodes('sA', {
      liveAcross: { sourceIds: ['sA', 'sB'], minLastHeard, keepNodeNums: [6] },
    });
    const all = await repo.getAllNodes('sA');
    const expected = [1, 2, 4, 5, 6, 9];
    expect(live.map((n) => Number(n.nodeNum)).sort((a, b) => a - b)).toEqual(expected);
    // Same rows, same order as the full read.
    expect(live.map((n) => Number(n.nodeNum))).toEqual(
      all.map((n) => Number(n.nodeNum)).filter((n) => expected.includes(n)),
    );
    expect(live.every((n) => n.sourceId === 'sA')).toBe(true);

    // The same nodes, looked up once and bound as a list.
    const filter = { sourceIds: ['sA', 'sB'], minLastHeard, keepNodeNums: [6] };
    const nodeNums = await repo.getLiveNodeNums(filter);
    expect([...nodeNums].sort((a, b) => a - b)).toEqual(expected);
    const listed = await repo.getAllNodes('sA', { liveAcross: { ...filter, nodeNums } });
    expect(listed.map((n) => Number(n.nodeNum))).toEqual(live.map((n) => Number(n.nodeNum)));
    expect(await repo.getAllNodes('sA', { liveAcross: { ...filter, nodeNums: [] } })).toEqual([]);

    // Composes with omitColumns, and an empty keep list is fine.
    const slim = await repo.getAllNodes('sA', {
      omitColumns: ['macaddr', 'updatedAt'],
      liveAcross: { sourceIds: ['sA'], minLastHeard, keepNodeNums: [] },
    });
    expect(slim.map((n) => Number(n.nodeNum)).sort((a, b) => a - b)).toEqual([1, 4, 5, 9]);
    expect('macaddr' in slim[0]).toBe(false);
  });

  it('getEarliestNodeCreatedAt - earliest createdAt of one source, null when none', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }
    expect(await repo.getEarliestNodeCreatedAt('sA')).toBeNull();
    // upsertNode stamps createdAt = now, so backdate the rows directly.
    const { nodes } = (repo as any).tables;
    const seed: Array<[number, string, number]> = [
      [21, 'sA', 1_760_000_050_000],
      [22, 'sA', 1_760_000_000_000],
      [23, 'sB', 1_750_000_000_000],
    ];
    for (const [num, sourceId, createdAt] of seed) {
      await repo.upsertNode(makeNode(num, { sourceId }));
      await (repo as any).db.update(nodes).set({ createdAt }).where(and(eq(nodes.nodeNum, num), eq(nodes.sourceId, sourceId)));
    }
    expect(await repo.getEarliestNodeCreatedAt('sA')).toBe(1_760_000_000_000);
    expect(await repo.getEarliestNodeCreatedAt('sB')).toBe(1_750_000_000_000);
    expect(await repo.getEarliestNodeCreatedAt('sZ')).toBeNull();
  });

  it('countNodesByChannel - counts one source\'s rows per channel', async () => {
    const backend = getBackend();
    if (!backend.available) {
      console.log(`⚠ Skipped: ${backend.skipReason}`);
      return;
    }
    await repo.upsertNode(makeNode(11, { sourceId: 'sA', channel: 0 }));
    await repo.upsertNode(makeNode(12, { sourceId: 'sA', channel: 0 }));
    await repo.upsertNode(makeNode(13, { sourceId: 'sA', channel: 2 }));
    await repo.upsertNode(makeNode(14, { sourceId: 'sA' }));
    await repo.upsertNode(makeNode(15, { sourceId: 'sB', channel: 0 }));

    const groups = await repo.countNodesByChannel('sA');
    const byChannel = new Map(groups.map((g) => [g.channel, g.count]));
    const total = groups.reduce((sum, g) => sum + g.count, 0);
    expect(total).toBe((await repo.getAllNodes('sA')).length);
    expect(byChannel.get(2)).toBe(1);
    // A row without a channel lands in the null group or channel 0 depending
    // on the column default; either way the filter reads it as channel 0.
    expect((byChannel.get(0) ?? 0) + (byChannel.get(null) ?? 0)).toBe(3);
    expect(await repo.countNodesByChannel('sZ')).toEqual([]);
  });
}

// --- SQLite Backend ---
describe('NodesRepository - SQLite Backend', () => {
  let testDb: TestDb;
  let backend: TestBackend;

  beforeEach(() => {
    testDb = createTestDb();
    backend = {
      dbType: 'sqlite',
      drizzleDb: testDb.db,
      exec: async (sql: string) => { testDb.sqlite.exec(sql); },
      close: async () => { testDb.close(); },
      available: true,
    };
  });

  afterEach(async () => {
    await backend.close();
  });

  runNodesTests(() => backend);
});

// --- PostgreSQL Backend ---
describe.skipIf(!postgresAvailable)('NodesRepository - PostgreSQL Backend', () => {
  let backend: TestBackend;

  beforeAll(async () => {
    backend = await createPostgresBackend(POSTGRES_CREATE, 'r_nodes');
    if (backend.available) {
      console.log('PostgreSQL connection established for nodes tests');
    } else {
      console.log(`⚠ ${backend.skipReason}`);
    }
  });

  afterAll(async () => {
    if (backend) {
      await backend.close();
    }
  });

  beforeEach(async () => {
    if (!backend.available) return;
    await clearTable(backend, 'nodes');
  });

  runNodesTests(() => backend);
});

// --- MySQL Backend ---
describe.skipIf(!mysqlAvailable)('NodesRepository - MySQL Backend', () => {
  let backend: TestBackend;

  beforeAll(async () => {
    backend = await createMysqlBackend(MYSQL_CREATE, 'r_nodes');
    if (backend.available) {
      console.log('MySQL connection established for nodes tests');
    } else {
      console.log(`⚠ ${backend.skipReason}`);
    }
  });

  afterAll(async () => {
    if (backend) {
      await backend.close();
    }
  });

  beforeEach(async () => {
    if (!backend.available) return;
    await clearTable(backend, 'nodes');
  });

  runNodesTests(() => backend);
});
