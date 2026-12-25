/**
 * MeshCore Repository Tests
 *
 * Slice 1 of multi-source MeshCore: every write to `meshcore_nodes` /
 * `meshcore_messages` must be stamped with its owning sourceId.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { MeshCoreRepository } from './meshcore.js';
import * as schema from '../schema/index.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';

describe('MeshCoreRepository — sourceId stamping', () => {
  let db: Database.Database;
  let drizzleDb: BetterSQLite3Database<typeof schema>;
  let repo: MeshCoreRepository;

  beforeEach(() => {
    const t = createTestDb();
    db = t.sqlite;
    drizzleDb = t.db;
    repo = new MeshCoreRepository(drizzleDb, 'sqlite');
  });

  afterEach(() => {
    db.close();
  });

  it('upsertNode persists out_path and path_len round-trip', async () => {
    // Round-trip the MeshCore per-contact route columns (migration 068).
    // Drizzle treats `outPath`/`pathLen` as `out_path`/`path_len` per the
    // schema mapping, so a getNodeByPublicKey read should return the same
    // values we wrote.
    await repo.upsertNode(
      { publicKey: 'pk-path', outPath: 'a3,7f,02', pathLen: 3 },
      'src-a',
    );
    const row = db.prepare(
      `SELECT out_path AS outPath, path_len AS pathLen FROM meshcore_nodes WHERE publicKey = 'pk-path'`,
    ).get() as { outPath: string; pathLen: number };
    expect(row.outPath).toBe('a3,7f,02');
    expect(row.pathLen).toBe(3);

    // Updating with null clears the columns (CMD_RESET_PATH path).
    await repo.upsertNode(
      { publicKey: 'pk-path', outPath: null, pathLen: null },
      'src-a',
    );
    const cleared = db.prepare(
      `SELECT out_path AS outPath, path_len AS pathLen FROM meshcore_nodes WHERE publicKey = 'pk-path'`,
    ).get() as { outPath: string | null; pathLen: number | null };
    expect(cleared.outPath).toBeNull();
    expect(cleared.pathLen).toBeNull();
  });

  it('upsertNode stamps sourceId on insert', async () => {
    await repo.upsertNode({ publicKey: 'pk-1', name: 'first' }, 'src-a');

    const row = db.prepare(`SELECT sourceId, name FROM meshcore_nodes WHERE publicKey = 'pk-1'`).get() as {
      sourceId: string;
      name: string;
    };
    expect(row.sourceId).toBe('src-a');
    expect(row.name).toBe('first');
  });

  it('upsertNode updates same-source row in place', async () => {
    await repo.upsertNode({ publicKey: 'pk-1', name: 'first' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-1', name: 'updated' }, 'src-a');

    const row = db.prepare(`SELECT sourceId, name FROM meshcore_nodes WHERE publicKey = 'pk-1'`).get() as {
      sourceId: string;
      name: string;
    };
    expect(row.sourceId).toBe('src-a');
    expect(row.name).toBe('updated');
  });

  it('upsertNode does NOT clobber stored name/position with incoming nulls (#3504)', async () => {
    // Seed a node with a learned name + position.
    await repo.upsertNode(
      { publicKey: 'pk-1', name: 'Repeater North', latitude: 43.65, longitude: -79.38 },
      'src-a',
    );
    // A later observation lacks position/name (e.g. a path-only advert), so the
    // callers pass `field ?? null`. These nulls must NOT wipe the stored values.
    await repo.upsertNode(
      { publicKey: 'pk-1', name: null, latitude: null, longitude: null, advType: 1 },
      'src-a',
    );

    const row = db.prepare(
      `SELECT name, latitude, longitude, advType FROM meshcore_nodes WHERE publicKey = 'pk-1'`,
    ).get() as { name: string; latitude: number; longitude: number; advType: number };
    expect(row.name).toBe('Repeater North');
    expect(row.latitude).toBeCloseTo(43.65);
    expect(row.longitude).toBeCloseTo(-79.38);
    expect(row.advType).toBe(1); // a provided value still updates
  });

  it('upsertNode persists lastAdvertHadPosition=false and keeps the stored coordinates (#5578)', async () => {
    await repo.upsertNode(
      { publicKey: 'pk-adv', name: 'Mover', latitude: 43.65, longitude: -79.38, positionSource: 'contact', lastAdvertHadPosition: true },
      'src-a',
    );
    // The next advert has no position: coordinates undefined, flag false.
    await repo.upsertNode(
      { publicKey: 'pk-adv', latitude: undefined, longitude: undefined, positionSource: undefined, lastAdvertHadPosition: false },
      'src-a',
    );
    const row = await repo.getNodeByPublicKeyAndSource('pk-adv', 'src-a');
    expect(row?.lastAdvertHadPosition).toBe(false);
    expect(row?.latitude).toBeCloseTo(43.65);
    expect(row?.longitude).toBeCloseTo(-79.38);
    expect(row?.positionSource).toBe('contact');
  });

  it('upsertNode stores advertSignatureVerified, lets false replace true, and keeps it when unobserved (#5909)', async () => {
    await repo.upsertNode({ publicKey: 'pk-sig', name: 'Signed', advertSignatureVerified: true }, 'src-a');
    expect((await repo.getNodeByPublicKeyAndSource('pk-sig', 'src-a'))?.advertSignatureVerified).toBe(true);
    // A non-MQTT write (undefined) keeps the marker.
    await repo.upsertNode({ publicKey: 'pk-sig', name: 'Signed' }, 'src-a');
    expect((await repo.getNodeByPublicKeyAndSource('pk-sig', 'src-a'))?.advertSignatureVerified).toBe(true);
    // A later unchecked/invalid advert clears it.
    await repo.upsertNode({ publicKey: 'pk-sig', advertSignatureVerified: false }, 'src-a');
    expect((await repo.getNodeByPublicKeyAndSource('pk-sig', 'src-a'))?.advertSignatureVerified).toBe(false);
  });

  it('upsertNode leaves lastAdvertHadPosition alone when the caller did not observe an advert (#5578)', async () => {
    await repo.upsertNode({ publicKey: 'pk-adv2', lastAdvertHadPosition: false }, 'src-a');
    // A telemetry / config write knows nothing about adverts.
    await repo.upsertNode({ publicKey: 'pk-adv2', batteryMv: 3900 }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-adv2', lastAdvertHadPosition: null }, 'src-a');
    expect((await repo.getNodeByPublicKeyAndSource('pk-adv2', 'src-a'))?.lastAdvertHadPosition).toBe(false);
    // A later advert with a position flips it back.
    await repo.upsertNode({ publicKey: 'pk-adv2', latitude: 10, longitude: 20, lastAdvertHadPosition: true }, 'src-a');
    expect((await repo.getNodeByPublicKeyAndSource('pk-adv2', 'src-a'))?.lastAdvertHadPosition).toBe(true);
  });

  it('a new node reads lastAdvertHadPosition as null (unknown) until an advert says otherwise (#5578)', async () => {
    await repo.upsertNode({ publicKey: 'pk-adv3', name: 'Stub' }, 'src-a');
    expect((await repo.getNodeByPublicKeyAndSource('pk-adv3', 'src-a'))?.lastAdvertHadPosition ?? null).toBeNull();
  });

  it('lastAdvertHadPosition is per source (#5578)', async () => {
    await repo.upsertNode({ publicKey: 'pk-adv4', lastAdvertHadPosition: false }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-adv4', lastAdvertHadPosition: true }, 'src-b');
    expect((await repo.getNodeByPublicKeyAndSource('pk-adv4', 'src-a'))?.lastAdvertHadPosition).toBe(false);
    expect((await repo.getNodeByPublicKeyAndSource('pk-adv4', 'src-b'))?.lastAdvertHadPosition).toBe(true);
  });

  it('upsertNode does not let a static contact position clobber an established telemetry fix (#3908)', async () => {
    // Telemetry poll records the node's true GNSS fix first.
    await repo.upsertNode(
      { publicKey: 'pk-1', latitude: 10, longitude: 20, positionSource: 'telemetry' },
      'src-a',
    );
    // A later contact advert re-asserts the static/advert-cached position —
    // this must NOT overwrite the telemetry fix, and must not log a spurious
    // position-history point for it.
    await repo.upsertNode(
      { publicKey: 'pk-1', latitude: 45, longitude: 90, positionSource: 'contact' },
      'src-a',
    );

    const row = db.prepare(
      `SELECT latitude, longitude, positionSource FROM meshcore_nodes WHERE publicKey = 'pk-1'`,
    ).get() as { latitude: number; longitude: number; positionSource: string };
    expect(row.latitude).toBeCloseTo(10);
    expect(row.longitude).toBeCloseTo(20);
    expect(row.positionSource).toBe('telemetry');

    const history = db.prepare(
      `SELECT COUNT(*) AS n FROM meshcore_position_history WHERE publicKey = 'pk-1'`,
    ).get() as { n: number };
    expect(history.n).toBe(1); // only the telemetry fix, not the clobbering contact write
  });

  it('upsertNode lets a fresh telemetry fix replace an established one (#3908)', async () => {
    await repo.upsertNode(
      { publicKey: 'pk-1', latitude: 10, longitude: 20, positionSource: 'telemetry' },
      'src-a',
    );
    await repo.upsertNode(
      { publicKey: 'pk-1', latitude: 11, longitude: 21, positionSource: 'telemetry' },
      'src-a',
    );

    const row = db.prepare(
      `SELECT latitude, longitude FROM meshcore_nodes WHERE publicKey = 'pk-1'`,
    ).get() as { latitude: number; longitude: number };
    expect(row.latitude).toBeCloseTo(11);
    expect(row.longitude).toBeCloseTo(21);
  });

  it('upsertNode still applies the contact position as a fallback when no telemetry fix exists yet (#3908)', async () => {
    await repo.upsertNode(
      { publicKey: 'pk-1', latitude: 45, longitude: 90, positionSource: 'contact' },
      'src-a',
    );

    const row = db.prepare(
      `SELECT latitude, longitude, positionSource FROM meshcore_nodes WHERE publicKey = 'pk-1'`,
    ).get() as { latitude: number; longitude: number; positionSource: string };
    expect(row.latitude).toBeCloseTo(45);
    expect(row.longitude).toBeCloseTo(90);
    expect(row.positionSource).toBe('contact');
  });

  it('upsertNode does not let an altitude-only contact write clobber a telemetry-sourced altitude (#3908)', async () => {
    // Telemetry poll records a fix including altitude.
    await repo.upsertNode(
      { publicKey: 'pk-1', latitude: 10, longitude: 20, altitude: 100, positionSource: 'telemetry' },
      'src-a',
    );
    // A later write carries only altitude (no lat/lon) and isn't tagged
    // 'telemetry' — this must not overwrite the telemetry-sourced altitude,
    // matching the precedence rule applied to lat/lon.
    await repo.upsertNode(
      { publicKey: 'pk-1', altitude: 5 },
      'src-a',
    );

    const row = db.prepare(
      `SELECT latitude, longitude, altitude, positionSource FROM meshcore_nodes WHERE publicKey = 'pk-1'`,
    ).get() as { latitude: number; longitude: number; altitude: number; positionSource: string };
    expect(row.latitude).toBeCloseTo(10);
    expect(row.longitude).toBeCloseTo(20);
    expect(row.altitude).toBeCloseTo(100);
    expect(row.positionSource).toBe('telemetry');
  });

  it('upsertNode writes a falsy-but-valid value like batteryMv: 0 (not skipped as "absent")', async () => {
    // Guards the merge guard's `!== null && !== undefined` test against a
    // future change to a truthiness check (`!v`), which would wrongly drop 0.
    await repo.upsertNode({ publicKey: 'pk-1', name: 'n', batteryMv: 4100 }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-1', batteryMv: 0 }, 'src-a');

    const row = db.prepare(
      `SELECT batteryMv, name FROM meshcore_nodes WHERE publicKey = 'pk-1'`,
    ).get() as { batteryMv: number; name: string };
    expect(row.batteryMv).toBe(0); // 0 is written, not skipped
    expect(row.name).toBe('n');    // unrelated field preserved
  });

  it('upsertNode does not let one source clobber another source\'s row', async () => {
    // Drop the SQLite PRIMARY KEY so the underlying schema can hold one
    // row per (publicKey, sourceId) — the eventual shape per the slice-1
    // PR description ("composite PK like Meshtastic"). Once that schema
    // change lands this guard goes away; the upsert-level scoping is
    // what we're proving here.
    db.exec(`
      DROP TABLE meshcore_nodes;
      CREATE TABLE meshcore_nodes (
        publicKey TEXT NOT NULL,
        name TEXT,
        advType INTEGER,
        txPower INTEGER,
        maxTxPower INTEGER,
        radioFreq REAL,
        radioBw REAL,
        radioSf INTEGER,
        radioCr INTEGER,
        latitude REAL,
        longitude REAL,
        altitude REAL,
        batteryMv INTEGER,
        uptimeSecs INTEGER,
        rssi INTEGER,
        snr REAL,
        lastHeard INTEGER,
        firstHeard INTEGER,
        hasAdminAccess INTEGER DEFAULT 0,
        lastAdminCheck INTEGER,
        isLocalNode INTEGER DEFAULT 0,
        isFavorite INTEGER DEFAULT 0,
        sourceId TEXT NOT NULL,
        telemetryEnabled INTEGER DEFAULT 0,
        telemetryIntervalMinutes INTEGER DEFAULT 60,
        lastTelemetryRequestAt INTEGER,
        lastTelemetrySuccessAt INTEGER,
        telemetryMissCount INTEGER DEFAULT 0,
        telemetryCooldownUntil INTEGER,
        neighborsEnabled INTEGER DEFAULT 0,
        neighborsIntervalMinutes INTEGER DEFAULT 60,
        lastNeighborsRequestAt INTEGER,
        timeSyncEnabled INTEGER DEFAULT 0,
        timeSyncIntervalMinutes INTEGER DEFAULT 720,
        lastTimeSyncAt INTEGER,
        repeaterNeighborAt INTEGER,
        lastAdvertHadPosition INTEGER,
        advertSignatureVerified INTEGER,
        isExcessivePackets INTEGER DEFAULT 0,
        packetRatePerHour INTEGER,
        advertRatePerHour INTEGER,
        packetRateLastChecked INTEGER,
        isTimeOffsetIssue INTEGER DEFAULT 0,
        timeOffsetSeconds INTEGER,
        timeOffsetSource TEXT,
        timeOffsetCheckedAt INTEGER,
        neighborWatchBaselinedAt INTEGER,
        positionOverrideEnabled INTEGER DEFAULT 0,
        latitudeOverride REAL,
        longitudeOverride REAL,
        altitudeOverride REAL,
        positionOverrideIsPrivate INTEGER DEFAULT 0,
        timezoneOverride TEXT,
        out_path TEXT,
        path_len INTEGER,
        adminCredential TEXT,
        aclLoginSelfKey TEXT,
        roomSyncEnabled INTEGER DEFAULT 0,
        roomSyncIntervalMinutes INTEGER DEFAULT 60,
        lastRoomSyncAt INTEGER,
        lastRoomPostAt INTEGER,
        roomSyncFailureCount INTEGER DEFAULT 0,
        roomSyncLastError TEXT,
        lastRoomLoginOkAt INTEGER,
        lastRoomClearAt INTEGER,
        roomCredential TEXT,
        positionSource TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        PRIMARY KEY (publicKey, sourceId)
      );
    `);

    await repo.upsertNode({ publicKey: 'pk-shared', name: 'A-owned' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-shared', name: 'B-owned' }, 'src-b');

    const rows = db
      .prepare(`SELECT sourceId, name FROM meshcore_nodes WHERE publicKey = 'pk-shared' ORDER BY sourceId`)
      .all() as Array<{ sourceId: string; name: string }>;

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ sourceId: 'src-a', name: 'A-owned' });
    expect(rows[1]).toEqual({ sourceId: 'src-b', name: 'B-owned' });
  });

  it('upsertNode lookup is sourceId-scoped (no cross-source UPDATE)', async () => {
    // Even with the singleton-PK schema in place, the repository must not
    // issue an UPDATE against another source's row. We seed src-a's row,
    // then have src-b try to upsert the same publicKey: src-a's row must
    // not be modified. (The INSERT may then collide on PK; that's a
    // schema-level concern handled by the composite-PK migration —
    // separately. The repository contract is the focus here.)
    await repo.upsertNode({ publicKey: 'pk-shared', name: 'A-owned' }, 'src-a');

    let threw = false;
    try {
      await repo.upsertNode({ publicKey: 'pk-shared', name: 'B-attempt' }, 'src-b');
    } catch {
      threw = true;
    }

    const aRow = db
      .prepare(`SELECT sourceId, name FROM meshcore_nodes WHERE publicKey = 'pk-shared' AND sourceId = 'src-a'`)
      .get() as { sourceId: string; name: string } | undefined;
    expect(aRow).toBeDefined();
    expect(aRow!.name).toBe('A-owned');
    // The row owned by src-a must never carry src-b's name.
    expect(aRow!.sourceId).toBe('src-a');
    // Either the INSERT collided (PK constraint) or it succeeded —
    // both are acceptable; the invariant is "src-a's row is untouched".
    expect(typeof threw).toBe('boolean');
  });

  it('upsertNode throws when called without a sourceId', async () => {
    // @ts-expect-error — exercising runtime guard
    await expect(repo.upsertNode({ publicKey: 'pk-1' }, '')).rejects.toThrow(/requires a sourceId/);
  });

  it('deleteNode reports whether a row was actually removed (#3878)', async () => {
    await repo.upsertNode({ publicKey: 'pk-del', name: 'Doomed' }, 'src-a');

    // No match (wrong source) → false, and the row survives.
    expect(await repo.deleteNode('pk-del', 'src-other')).toBe(false);
    expect(await repo.getNodeByPublicKeyAndSource('pk-del', 'src-a')).not.toBeNull();

    // Unknown key → false.
    expect(await repo.deleteNode('pk-missing', 'src-a')).toBe(false);

    // Real match → true, and the row is gone.
    expect(await repo.deleteNode('pk-del', 'src-a')).toBe(true);
    expect(await repo.getNodeByPublicKeyAndSource('pk-del', 'src-a')).toBeNull();

    // Deleting again (already gone) → false.
    expect(await repo.deleteNode('pk-del', 'src-a')).toBe(false);
  });

  it('insertMessage stamps sourceId', async () => {
    await repo.insertMessage(
      {
        id: 'm1',
        fromPublicKey: 'pk-1',
        text: 'hello',
        timestamp: 1000,
        createdAt: 1000,
      },
      'src-a',
    );

    const row = db.prepare(`SELECT sourceId, text FROM meshcore_messages WHERE id = 'm1'`).get() as {
      sourceId: string;
      text: string;
    };
    expect(row.sourceId).toBe('src-a');
    expect(row.text).toBe('hello');
  });

  it('insertMessage persists fractional snr (#5175 — MeshCore SNR is quarter-dB)', async () => {
    await repo.insertMessage(
      { id: 'm-snr', fromPublicKey: 'pk-1', text: 'fractional snr', timestamp: 3000, createdAt: 3000, rssi: -116, snr: -8.25 },
      'src-a',
    );

    const row = db.prepare(`SELECT rssi, snr FROM meshcore_messages WHERE id = 'm-snr'`).get() as {
      rssi: number;
      snr: number;
    };
    expect(row.rssi).toBe(-116);
    expect(row.snr).toBeCloseTo(-8.25);
  });

  it('insertMessage persists hopCount + routePath and reads them back (#3742)', async () => {
    await repo.insertMessage(
      { id: 'm-route', fromPublicKey: 'pk-1', text: 'relayed', timestamp: 2000, createdAt: 2000, hopCount: 2, routePath: 'a3,7f' },
      'src-a',
    );
    await repo.insertMessage(
      { id: 'm-direct', fromPublicKey: 'pk-1', text: 'direct', timestamp: 2001, createdAt: 2001, hopCount: 0, routePath: null },
      'src-a',
    );
    const msgs = await repo.getRecentMessages(10, 'src-a');
    const relayed = msgs.find((m) => m.id === 'm-route')!;
    const direct = msgs.find((m) => m.id === 'm-direct')!;
    expect(relayed.hopCount).toBe(2);
    expect(relayed.routePath).toBe('a3,7f');
    expect(direct.hopCount).toBe(0);
    expect(direct.routePath).toBeNull();
  });

  it('insertMessage leaves hopCount/routePath null when omitted (pre-migration rows)', async () => {
    // A message inserted without the new fields (legacy callers, or rows that
    // predate migration 105) must read back as null — not undefined — so the
    // boot DB-load `?? null` mapping and the UI's `typeof === 'number'` guard
    // behave correctly.
    await repo.insertMessage(
      { id: 'm-legacy', fromPublicKey: 'pk-1', text: 'no route', timestamp: 2002, createdAt: 2002 },
      'src-a',
    );
    const legacy = (await repo.getRecentMessages(10, 'src-a')).find((m) => m.id === 'm-legacy')!;
    expect(legacy.hopCount).toBeNull();
    expect(legacy.routePath).toBeNull();
  });

  it('insertMessage persists scopeCode + scopeName and reads them back (#3742 Phase 2)', async () => {
    await repo.insertMessage(
      { id: 'm-scoped', fromPublicKey: 'pk-1', text: 'scoped', timestamp: 3000, createdAt: 3000, scopeCode: 30479, scopeName: 'muenchen' },
      'src-a',
    );
    await repo.insertMessage(
      { id: 'm-unscoped', fromPublicKey: 'pk-1', text: 'unscoped', timestamp: 3001, createdAt: 3001, scopeCode: 0, scopeName: null },
      'src-a',
    );
    await repo.insertMessage(
      { id: 'm-unknown', fromPublicKey: 'pk-1', text: 'scoped-unknown', timestamp: 3002, createdAt: 3002, scopeCode: 12345, scopeName: null },
      'src-a',
    );
    const msgs = await repo.getRecentMessages(10, 'src-a');
    const scoped = msgs.find((m) => m.id === 'm-scoped')!;
    const unscoped = msgs.find((m) => m.id === 'm-unscoped')!;
    const unknown = msgs.find((m) => m.id === 'm-unknown')!;
    expect(scoped.scopeCode).toBe(30479);
    expect(scoped.scopeName).toBe('muenchen');
    expect(unscoped.scopeCode).toBe(0);     // 0 = known-unscoped sentinel, must round-trip (not coerced to null)
    expect(unscoped.scopeName).toBeNull();
    expect(unknown.scopeCode).toBe(12345);
    expect(unknown.scopeName).toBeNull();
  });

  it('insertMessage leaves scopeCode/scopeName null when omitted', async () => {
    await repo.insertMessage(
      { id: 'm-noscope', fromPublicKey: 'pk-1', text: 'no scope info', timestamp: 3003, createdAt: 3003 },
      'src-a',
    );
    const row = (await repo.getRecentMessages(10, 'src-a')).find((m) => m.id === 'm-noscope')!;
    expect(row.scopeCode).toBeNull();
    expect(row.scopeName).toBeNull();
  });

  it('insertMessage throws when called without a sourceId', async () => {
    await expect(
      repo.insertMessage(
        {
          id: 'm1',
          fromPublicKey: 'pk-1',
          text: 'hello',
          timestamp: 1000,
          createdAt: 1000,
        },
        '',
      ),
    ).rejects.toThrow(/requires a sourceId/);
  });

  // ============ Per-node telemetry retrieval config (migration 060) ============

  it('setNodeTelemetryConfig inserts a stub row when none exists', async () => {
    await repo.setNodeTelemetryConfig('src-a', 'pk-new', {
      enabled: true,
      intervalMinutes: 15,
    });

    const row = db
      .prepare(
        `SELECT sourceId, telemetryEnabled, telemetryIntervalMinutes
         FROM meshcore_nodes WHERE publicKey = 'pk-new'`,
      )
      .get() as { sourceId: string; telemetryEnabled: number; telemetryIntervalMinutes: number };
    expect(row.sourceId).toBe('src-a');
    expect(row.telemetryEnabled).toBe(1);
    expect(row.telemetryIntervalMinutes).toBe(15);
  });

  it('setNodeTelemetryConfig updates an existing row in place', async () => {
    await repo.upsertNode({ publicKey: 'pk-1', name: 'a' }, 'src-a');
    await repo.setNodeTelemetryConfig('src-a', 'pk-1', { enabled: true });
    await repo.setNodeTelemetryConfig('src-a', 'pk-1', { intervalMinutes: 30 });

    const row = db
      .prepare(
        `SELECT telemetryEnabled, telemetryIntervalMinutes
         FROM meshcore_nodes WHERE publicKey = 'pk-1'`,
      )
      .get() as { telemetryEnabled: number; telemetryIntervalMinutes: number };
    expect(row.telemetryEnabled).toBe(1);
    expect(row.telemetryIntervalMinutes).toBe(30);
  });

  it('setNodeTelemetryConfig is scoped by sourceId — same publicKey on two sources is independent', async () => {
    // Composite-PK schema mirrors the prior cross-source guard test: lets
    // one publicKey exist twice, scoped by sourceId. Must include every
    // column Drizzle's MeshCoreNode schema declares, since drizzle SELECT
    // pulls all of them by name.
    db.exec(`
      DROP TABLE meshcore_nodes;
      CREATE TABLE meshcore_nodes (
        publicKey TEXT NOT NULL,
        name TEXT,
        advType INTEGER,
        txPower INTEGER,
        maxTxPower INTEGER,
        radioFreq REAL,
        radioBw REAL,
        radioSf INTEGER,
        radioCr INTEGER,
        latitude REAL,
        longitude REAL,
        altitude REAL,
        batteryMv INTEGER,
        uptimeSecs INTEGER,
        rssi INTEGER,
        snr REAL,
        lastHeard INTEGER,
        firstHeard INTEGER,
        hasAdminAccess INTEGER DEFAULT 0,
        lastAdminCheck INTEGER,
        isLocalNode INTEGER DEFAULT 0,
        isFavorite INTEGER DEFAULT 0,
        sourceId TEXT NOT NULL,
        telemetryEnabled INTEGER DEFAULT 0,
        telemetryIntervalMinutes INTEGER DEFAULT 60,
        lastTelemetryRequestAt INTEGER,
        lastTelemetrySuccessAt INTEGER,
        telemetryMissCount INTEGER DEFAULT 0,
        telemetryCooldownUntil INTEGER,
        neighborsEnabled INTEGER DEFAULT 0,
        neighborsIntervalMinutes INTEGER DEFAULT 60,
        lastNeighborsRequestAt INTEGER,
        timeSyncEnabled INTEGER DEFAULT 0,
        timeSyncIntervalMinutes INTEGER DEFAULT 720,
        lastTimeSyncAt INTEGER,
        repeaterNeighborAt INTEGER,
        lastAdvertHadPosition INTEGER,
        advertSignatureVerified INTEGER,
        isExcessivePackets INTEGER DEFAULT 0,
        packetRatePerHour INTEGER,
        advertRatePerHour INTEGER,
        packetRateLastChecked INTEGER,
        isTimeOffsetIssue INTEGER DEFAULT 0,
        timeOffsetSeconds INTEGER,
        timeOffsetSource TEXT,
        timeOffsetCheckedAt INTEGER,
        neighborWatchBaselinedAt INTEGER,
        positionOverrideEnabled INTEGER DEFAULT 0,
        latitudeOverride REAL,
        longitudeOverride REAL,
        altitudeOverride REAL,
        positionOverrideIsPrivate INTEGER DEFAULT 0,
        timezoneOverride TEXT,
        out_path TEXT,
        path_len INTEGER,
        adminCredential TEXT,
        aclLoginSelfKey TEXT,
        roomSyncEnabled INTEGER DEFAULT 0,
        roomSyncIntervalMinutes INTEGER DEFAULT 60,
        lastRoomSyncAt INTEGER,
        lastRoomPostAt INTEGER,
        roomSyncFailureCount INTEGER DEFAULT 0,
        roomSyncLastError TEXT,
        lastRoomLoginOkAt INTEGER,
        lastRoomClearAt INTEGER,
        roomCredential TEXT,
        positionSource TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        PRIMARY KEY (publicKey, sourceId)
      );
    `);
    await repo.upsertNode({ publicKey: 'pk-1', name: 'a' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-1', name: 'b' }, 'src-b');
    await repo.setNodeTelemetryConfig('src-a', 'pk-1', { enabled: true, intervalMinutes: 10 });
    await repo.setNodeTelemetryConfig('src-b', 'pk-1', { enabled: false, intervalMinutes: 90 });

    const rows = db
      .prepare(
        `SELECT sourceId, telemetryEnabled, telemetryIntervalMinutes
         FROM meshcore_nodes WHERE publicKey = 'pk-1' ORDER BY sourceId`,
      )
      .all() as Array<{ sourceId: string; telemetryEnabled: number; telemetryIntervalMinutes: number }>;
    expect(rows).toHaveLength(2);
    const a = rows.find((r) => r.sourceId === 'src-a')!;
    const b = rows.find((r) => r.sourceId === 'src-b')!;
    expect(a.telemetryEnabled).toBe(1);
    expect(a.telemetryIntervalMinutes).toBe(10);
    expect(b.telemetryEnabled).toBe(0);
    expect(b.telemetryIntervalMinutes).toBe(90);
  });

  it('getTelemetryEnabledNodes only returns rows with telemetryEnabled=true and matching sourceId', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-2' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-3' }, 'src-b');
    await repo.setNodeTelemetryConfig('src-a', 'pk-1', { enabled: true });
    await repo.setNodeTelemetryConfig('src-a', 'pk-2', { enabled: false });
    await repo.setNodeTelemetryConfig('src-b', 'pk-3', { enabled: true });

    const aResult = await repo.getTelemetryEnabledNodes('src-a');
    expect(aResult.map((n) => n.publicKey)).toEqual(['pk-1']);

    const bResult = await repo.getTelemetryEnabledNodes('src-b');
    expect(bResult.map((n) => n.publicKey)).toEqual(['pk-3']);
  });

  it('getLowVoltageNodes returns only same-source rows below the threshold with a positive batteryMv', async () => {
    await repo.upsertNode({ publicKey: 'pk-low', batteryMv: 3100 }, 'src-a');   // below 3300 → included
    await repo.upsertNode({ publicKey: 'pk-high', batteryMv: 3900 }, 'src-a');  // above 3300 → excluded
    await repo.upsertNode({ publicKey: 'pk-null', batteryMv: null }, 'src-a');  // no telemetry → excluded
    await repo.upsertNode({ publicKey: 'pk-zero', batteryMv: 0 }, 'src-a');     // non-positive → excluded
    await repo.upsertNode({ publicKey: 'pk-other', batteryMv: 3000 }, 'src-b'); // other source → excluded

    const result = await repo.getLowVoltageNodes('src-a', 3300);
    expect(result.map((n) => n.publicKey)).toEqual(['pk-low']);
    expect(result[0].batteryMv).toBe(3100);
  });

  it('getInactiveMeshcoreNodes returns only same-source rows whose lastHeard is older than the cutoff', async () => {
    // MeshCore lastHeard is in milliseconds; the cutoff is a millisecond value.
    const cutoffMs = 1_000_000;
    await repo.upsertNode({ publicKey: 'pk-old', lastHeard: 500_000 }, 'src-a');    // older → included
    await repo.upsertNode({ publicKey: 'pk-new', lastHeard: 2_000_000 }, 'src-a');  // newer → excluded
    await repo.upsertNode({ publicKey: 'pk-null', lastHeard: null }, 'src-a');      // never heard → excluded
    await repo.upsertNode({ publicKey: 'pk-other', lastHeard: 500_000 }, 'src-b');  // other source → excluded

    const result = await repo.getInactiveMeshcoreNodes('src-a', cutoffMs);
    expect(result.map((n) => n.publicKey)).toEqual(['pk-old']);
  });

  it('markTelemetryRequested stamps lastTelemetryRequestAt', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.setNodeTelemetryConfig('src-a', 'pk-1', { enabled: true });
    await repo.markTelemetryRequested('src-a', 'pk-1', 999_999);

    const row = db
      .prepare(`SELECT lastTelemetryRequestAt FROM meshcore_nodes WHERE publicKey = 'pk-1'`)
      .get() as { lastTelemetryRequestAt: number };
    expect(row.lastTelemetryRequestAt).toBe(999_999);
  });

  it('setNodeTelemetryConfig throws without a sourceId', async () => {
    await expect(
      repo.setNodeTelemetryConfig('', 'pk-1', { enabled: true }),
    ).rejects.toThrow(/requires a sourceId/);
  });

  // ============ Neighbours-retrieval config (#4618) ============

  it('getNeighborsEnabledNodes only returns rows with neighborsEnabled=true and matching sourceId', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-2' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-3' }, 'src-b');
    await repo.setNodeNeighborsConfig('src-a', 'pk-1', { enabled: true });
    await repo.setNodeNeighborsConfig('src-a', 'pk-2', { enabled: false });
    await repo.setNodeNeighborsConfig('src-b', 'pk-3', { enabled: true });

    const aResult = await repo.getNeighborsEnabledNodes('src-a');
    expect(aResult.map((n) => n.publicKey)).toEqual(['pk-1']);

    const bResult = await repo.getNeighborsEnabledNodes('src-b');
    expect(bResult.map((n) => n.publicKey)).toEqual(['pk-3']);
  });

  it('markNeighborsRequested stamps lastNeighborsRequestAt WITHOUT touching lastTelemetryRequestAt', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.setNodeNeighborsConfig('src-a', 'pk-1', { enabled: true });
    await repo.markTelemetryRequested('src-a', 'pk-1', 111_111);
    await repo.markNeighborsRequested('src-a', 'pk-1', 999_999);

    const row = db
      .prepare(`SELECT lastNeighborsRequestAt, lastTelemetryRequestAt FROM meshcore_nodes WHERE publicKey = 'pk-1'`)
      .get() as { lastNeighborsRequestAt: number; lastTelemetryRequestAt: number };
    // The two cadences must stay independent — a neighbours poll must never
    // reset the telemetry timer (#4618).
    expect(row.lastNeighborsRequestAt).toBe(999_999);
    expect(row.lastTelemetryRequestAt).toBe(111_111);
  });

  it('setNodeNeighborsConfig is scoped by sourceId — same publicKey on two sources is independent', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-b');
    await repo.setNodeNeighborsConfig('src-a', 'pk-1', { enabled: true, intervalMinutes: 10 });
    await repo.setNodeNeighborsConfig('src-b', 'pk-1', { enabled: false, intervalMinutes: 90 });

    const a = await repo.getNeighborsEnabledNodes('src-a');
    expect(a.map((n) => n.publicKey)).toEqual(['pk-1']);
    const b = await repo.getNeighborsEnabledNodes('src-b');
    expect(b).toHaveLength(0);
  });

  it('setNodeNeighborsConfig throws without a sourceId', async () => {
    await expect(
      repo.setNodeNeighborsConfig('', 'pk-1', { enabled: true }),
    ).rejects.toThrow(/requires a sourceId/);
  });

  // ============ Time-sync config (#4916) ============

  it('getTimeSyncEnabledNodes only returns rows with timeSyncEnabled=true and matching sourceId', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-2' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-3' }, 'src-b');
    await repo.setNodeTimeSyncConfig('src-a', 'pk-1', { enabled: true });
    await repo.setNodeTimeSyncConfig('src-a', 'pk-2', { enabled: false });
    await repo.setNodeTimeSyncConfig('src-b', 'pk-3', { enabled: true });

    const aResult = await repo.getTimeSyncEnabledNodes('src-a');
    expect(aResult.map((n) => n.publicKey)).toEqual(['pk-1']);

    const bResult = await repo.getTimeSyncEnabledNodes('src-b');
    expect(bResult.map((n) => n.publicKey)).toEqual(['pk-3']);
  });

  it('markTimeSyncRequested stamps lastTimeSyncAt WITHOUT touching the other two cadences', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.setNodeTimeSyncConfig('src-a', 'pk-1', { enabled: true });
    await repo.markTelemetryRequested('src-a', 'pk-1', 111_111);
    await repo.markNeighborsRequested('src-a', 'pk-1', 222_222);
    await repo.markTimeSyncRequested('src-a', 'pk-1', 999_999);

    const row = db
      .prepare(
        `SELECT lastTimeSyncAt, lastNeighborsRequestAt, lastTelemetryRequestAt
         FROM meshcore_nodes WHERE publicKey = 'pk-1'`,
      )
      .get() as {
      lastTimeSyncAt: number;
      lastNeighborsRequestAt: number;
      lastTelemetryRequestAt: number;
    };
    // All three cadences must stay independent — a time-sync must never reset
    // the telemetry or neighbours timer (#4916).
    expect(row.lastTimeSyncAt).toBe(999_999);
    expect(row.lastNeighborsRequestAt).toBe(222_222);
    expect(row.lastTelemetryRequestAt).toBe(111_111);
  });

  it('setNodeTimeSyncConfig seeds a stub row with the 12-hour default interval', async () => {
    await repo.setNodeTimeSyncConfig('src-a', 'pk-new', { enabled: true });
    const row = db
      .prepare(`SELECT timeSyncEnabled, timeSyncIntervalMinutes FROM meshcore_nodes WHERE publicKey = 'pk-new'`)
      .get() as { timeSyncEnabled: number; timeSyncIntervalMinutes: number };
    expect(row.timeSyncEnabled).toBe(1);
    expect(row.timeSyncIntervalMinutes).toBe(720);
  });

  it('setNodeTimeSyncConfig is scoped by sourceId — same publicKey on two sources is independent', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-b');
    await repo.setNodeTimeSyncConfig('src-a', 'pk-1', { enabled: true, intervalMinutes: 720 });
    await repo.setNodeTimeSyncConfig('src-b', 'pk-1', { enabled: false, intervalMinutes: 1440 });

    const a = await repo.getTimeSyncEnabledNodes('src-a');
    expect(a.map((n) => n.publicKey)).toEqual(['pk-1']);
    const b = await repo.getTimeSyncEnabledNodes('src-b');
    expect(b).toHaveLength(0);
  });

  it('setNodeTimeSyncConfig leaves the unspecified field intact on update', async () => {
    await repo.upsertNode({ publicKey: 'pk-1' }, 'src-a');
    await repo.setNodeTimeSyncConfig('src-a', 'pk-1', { enabled: true, intervalMinutes: 1440 });
    await repo.setNodeTimeSyncConfig('src-a', 'pk-1', { enabled: false });

    const row = db
      .prepare(`SELECT timeSyncEnabled, timeSyncIntervalMinutes FROM meshcore_nodes WHERE publicKey = 'pk-1'`)
      .get() as { timeSyncEnabled: number; timeSyncIntervalMinutes: number };
    expect(row.timeSyncEnabled).toBe(0);
    expect(row.timeSyncIntervalMinutes).toBe(1440);
  });

  it('setNodeTimeSyncConfig throws without a sourceId', async () => {
    await expect(
      repo.setNodeTimeSyncConfig('', 'pk-1', { enabled: true }),
    ).rejects.toThrow(/requires a sourceId/);
  });

  it('markTimeSyncRequested throws without a sourceId', async () => {
    await expect(
      repo.markTimeSyncRequested('', 'pk-1', 1),
    ).rejects.toThrow(/requires a sourceId/);
  });

  // ============ Composite-PK regression (issue: UNIQUE constraint failed) ============

  it('setNodeTelemetryConfig succeeds for the same publicKey under two sources on the composite-PK schema', async () => {
    // Post-migration-061 schema: PK is (sourceId, publicKey). This was the
    // bug repro — POST /api/sources/{sourceId}/meshcore/nodes/{publicKey}
    // /telemetry-config raised `UNIQUE constraint failed:
    // meshcore_nodes.publicKey` when the same key already existed under a
    // different source.
    db.exec(`
      DROP TABLE meshcore_nodes;
      CREATE TABLE meshcore_nodes (
        publicKey TEXT NOT NULL,
        name TEXT,
        advType INTEGER,
        txPower INTEGER,
        maxTxPower INTEGER,
        radioFreq REAL,
        radioBw REAL,
        radioSf INTEGER,
        radioCr INTEGER,
        latitude REAL,
        longitude REAL,
        altitude REAL,
        batteryMv INTEGER,
        uptimeSecs INTEGER,
        rssi INTEGER,
        snr REAL,
        lastHeard INTEGER,
        firstHeard INTEGER,
        hasAdminAccess INTEGER DEFAULT 0,
        lastAdminCheck INTEGER,
        isLocalNode INTEGER DEFAULT 0,
        isFavorite INTEGER DEFAULT 0,
        sourceId TEXT NOT NULL,
        telemetryEnabled INTEGER DEFAULT 0,
        telemetryIntervalMinutes INTEGER DEFAULT 60,
        lastTelemetryRequestAt INTEGER,
        lastTelemetrySuccessAt INTEGER,
        telemetryMissCount INTEGER DEFAULT 0,
        telemetryCooldownUntil INTEGER,
        neighborsEnabled INTEGER DEFAULT 0,
        neighborsIntervalMinutes INTEGER DEFAULT 60,
        lastNeighborsRequestAt INTEGER,
        timeSyncEnabled INTEGER DEFAULT 0,
        timeSyncIntervalMinutes INTEGER DEFAULT 720,
        lastTimeSyncAt INTEGER,
        repeaterNeighborAt INTEGER,
        lastAdvertHadPosition INTEGER,
        advertSignatureVerified INTEGER,
        isExcessivePackets INTEGER DEFAULT 0,
        packetRatePerHour INTEGER,
        advertRatePerHour INTEGER,
        packetRateLastChecked INTEGER,
        isTimeOffsetIssue INTEGER DEFAULT 0,
        timeOffsetSeconds INTEGER,
        timeOffsetSource TEXT,
        timeOffsetCheckedAt INTEGER,
        neighborWatchBaselinedAt INTEGER,
        positionOverrideEnabled INTEGER DEFAULT 0,
        latitudeOverride REAL,
        longitudeOverride REAL,
        altitudeOverride REAL,
        positionOverrideIsPrivate INTEGER DEFAULT 0,
        timezoneOverride TEXT,
        out_path TEXT,
        path_len INTEGER,
        adminCredential TEXT,
        aclLoginSelfKey TEXT,
        roomSyncEnabled INTEGER DEFAULT 0,
        roomSyncIntervalMinutes INTEGER DEFAULT 60,
        lastRoomSyncAt INTEGER,
        lastRoomPostAt INTEGER,
        roomSyncFailureCount INTEGER DEFAULT 0,
        roomSyncLastError TEXT,
        lastRoomLoginOkAt INTEGER,
        lastRoomClearAt INTEGER,
        roomCredential TEXT,
        positionSource TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        PRIMARY KEY (sourceId, publicKey)
      );
    `);

    // src-a owns the key first.
    await repo.setNodeTelemetryConfig('src-a', 'pk-shared', {
      enabled: true,
      intervalMinutes: 15,
    });

    // src-b setting telemetry-config on the SAME publicKey must NOT
    // raise UNIQUE constraint failed.
    await expect(
      repo.setNodeTelemetryConfig('src-b', 'pk-shared', {
        enabled: true,
        intervalMinutes: 45,
      }),
    ).resolves.not.toThrow();

    const rows = db
      .prepare(
        `SELECT sourceId, telemetryEnabled, telemetryIntervalMinutes
         FROM meshcore_nodes WHERE publicKey = 'pk-shared' ORDER BY sourceId`,
      )
      .all() as Array<{ sourceId: string; telemetryEnabled: number; telemetryIntervalMinutes: number }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ sourceId: 'src-a', telemetryEnabled: 1, telemetryIntervalMinutes: 15 });
    expect(rows[1]).toEqual({ sourceId: 'src-b', telemetryEnabled: 1, telemetryIntervalMinutes: 45 });
  });

  it('deleteNode requires a sourceId and only removes the matching (sourceId, publicKey) row', async () => {
    db.exec(`
      DROP TABLE meshcore_nodes;
      CREATE TABLE meshcore_nodes (
        publicKey TEXT NOT NULL,
        name TEXT,
        advType INTEGER,
        txPower INTEGER,
        maxTxPower INTEGER,
        radioFreq REAL,
        radioBw REAL,
        radioSf INTEGER,
        radioCr INTEGER,
        latitude REAL,
        longitude REAL,
        altitude REAL,
        batteryMv INTEGER,
        uptimeSecs INTEGER,
        rssi INTEGER,
        snr REAL,
        lastHeard INTEGER,
        firstHeard INTEGER,
        hasAdminAccess INTEGER DEFAULT 0,
        lastAdminCheck INTEGER,
        isLocalNode INTEGER DEFAULT 0,
        isFavorite INTEGER DEFAULT 0,
        sourceId TEXT NOT NULL,
        telemetryEnabled INTEGER DEFAULT 0,
        telemetryIntervalMinutes INTEGER DEFAULT 60,
        lastTelemetryRequestAt INTEGER,
        lastTelemetrySuccessAt INTEGER,
        telemetryMissCount INTEGER DEFAULT 0,
        telemetryCooldownUntil INTEGER,
        neighborsEnabled INTEGER DEFAULT 0,
        neighborsIntervalMinutes INTEGER DEFAULT 60,
        lastNeighborsRequestAt INTEGER,
        timeSyncEnabled INTEGER DEFAULT 0,
        timeSyncIntervalMinutes INTEGER DEFAULT 720,
        lastTimeSyncAt INTEGER,
        repeaterNeighborAt INTEGER,
        lastAdvertHadPosition INTEGER,
        advertSignatureVerified INTEGER,
        isExcessivePackets INTEGER DEFAULT 0,
        packetRatePerHour INTEGER,
        advertRatePerHour INTEGER,
        packetRateLastChecked INTEGER,
        isTimeOffsetIssue INTEGER DEFAULT 0,
        timeOffsetSeconds INTEGER,
        timeOffsetSource TEXT,
        timeOffsetCheckedAt INTEGER,
        neighborWatchBaselinedAt INTEGER,
        positionOverrideEnabled INTEGER DEFAULT 0,
        latitudeOverride REAL,
        longitudeOverride REAL,
        altitudeOverride REAL,
        positionOverrideIsPrivate INTEGER DEFAULT 0,
        timezoneOverride TEXT,
        out_path TEXT,
        path_len INTEGER,
        adminCredential TEXT,
        aclLoginSelfKey TEXT,
        roomSyncEnabled INTEGER DEFAULT 0,
        roomSyncIntervalMinutes INTEGER DEFAULT 60,
        lastRoomSyncAt INTEGER,
        lastRoomPostAt INTEGER,
        roomSyncFailureCount INTEGER DEFAULT 0,
        roomSyncLastError TEXT,
        lastRoomLoginOkAt INTEGER,
        lastRoomClearAt INTEGER,
        roomCredential TEXT,
        positionSource TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        PRIMARY KEY (sourceId, publicKey)
      );
    `);

    await repo.upsertNode({ publicKey: 'pk-shared', name: 'A' }, 'src-a');
    await repo.upsertNode({ publicKey: 'pk-shared', name: 'B' }, 'src-b');

    // Guard against missing sourceId
    await expect(repo.deleteNode('pk-shared', '')).rejects.toThrow(/requires a sourceId/);

    // Source-scoped delete leaves the other source's row alone
    const ok = await repo.deleteNode('pk-shared', 'src-a');
    expect(ok).toBe(true);

    const rows = db
      .prepare(`SELECT sourceId, name FROM meshcore_nodes WHERE publicKey = 'pk-shared'`)
      .all() as Array<{ sourceId: string; name: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ sourceId: 'src-b', name: 'B' });
  });

  // ============ Per-channel message retrieval (#3442) ============
  //
  // getChannelMessages returns each channel's own backlog, scoped to a source,
  // independent of the global recent-tail that getRecentMessages serves.
  describe('getChannelMessages', () => {
    const insert = (
      id: string,
      fields: { fromPublicKey: string; toPublicKey?: string | null; timestamp: number; text?: string },
      sourceId: string,
    ) =>
      repo.insertMessage(
        {
          id,
          fromPublicKey: fields.fromPublicKey,
          toPublicKey: fields.toPublicKey ?? null,
          text: fields.text ?? id,
          timestamp: fields.timestamp,
          createdAt: fields.timestamp,
        },
        sourceId,
      );

    it('returns only the requested channel, source-scoped', async () => {
      await insert('c1-recv', { fromPublicKey: 'channel-1', timestamp: 100 }, 'src-a');
      await insert('c1-sent', { fromPublicKey: 'a'.repeat(64), toPublicKey: 'channel-1', timestamp: 110 }, 'src-a');
      await insert('c2-recv', { fromPublicKey: 'channel-2', timestamp: 120 }, 'src-a');
      await insert('dm', { fromPublicKey: 'cafe'.repeat(16), toPublicKey: 'beef'.repeat(16), timestamp: 130 }, 'src-a');
      // Same channel index but a different source must not leak in.
      await insert('c1-other-src', { fromPublicKey: 'channel-1', timestamp: 140 }, 'src-b');

      const rows = await repo.getChannelMessages(1, 100, 'src-a');
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['c1-recv', 'c1-sent']);
    });

    it('includes legacy channel-0 broadcasts (null recipient, non-channel sender)', async () => {
      await insert('c0-recv', { fromPublicKey: 'channel-0', timestamp: 200 }, 'src-a');
      // Pre-phase-2 outbound channel-0: null recipient, real-pubkey sender.
      await insert('c0-legacy', { fromPublicKey: 'a'.repeat(64), toPublicKey: null, timestamp: 210 }, 'src-a');
      // A different channel's received msg must NOT match the channel-0 legacy rule.
      await insert('c1-recv', { fromPublicKey: 'channel-1', timestamp: 220 }, 'src-a');

      const rows = await repo.getChannelMessages(0, 100, 'src-a');
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['c0-legacy', 'c0-recv']);
    });

    it('does not apply the legacy null-recipient rule to non-zero channels', async () => {
      await insert('c1-recv', { fromPublicKey: 'channel-1', timestamp: 300 }, 'src-a');
      await insert('legacy-bcast', { fromPublicKey: 'a'.repeat(64), toPublicKey: null, timestamp: 310 }, 'src-a');

      const rows = await repo.getChannelMessages(1, 100, 'src-a');
      expect(rows.map(r => r.id)).toEqual(['c1-recv']);
    });

    it('honors the limit and returns newest-first', async () => {
      for (let i = 0; i < 5; i++) {
        await insert(`c1-${i}`, { fromPublicKey: 'channel-1', timestamp: 400 + i }, 'src-a');
      }
      const rows = await repo.getChannelMessages(1, 2, 'src-a');
      expect(rows.map(r => r.id)).toEqual(['c1-4', 'c1-3']);
    });

    // #4460 — infinite-scroll pagination for the MeshCore channel view.
    it('honors offset to page further back into history', async () => {
      for (let i = 0; i < 5; i++) {
        await insert(`c1-${i}`, { fromPublicKey: 'channel-1', timestamp: 500 + i }, 'src-a');
      }
      const firstPage = await repo.getChannelMessages(1, 2, 'src-a', 0);
      expect(firstPage.map(r => r.id)).toEqual(['c1-4', 'c1-3']);
      const secondPage = await repo.getChannelMessages(1, 2, 'src-a', 2);
      expect(secondPage.map(r => r.id)).toEqual(['c1-2', 'c1-1']);
      const thirdPage = await repo.getChannelMessages(1, 2, 'src-a', 4);
      expect(thirdPage.map(r => r.id)).toEqual(['c1-0']);
    });

    it('defaults offset to 0 when omitted', async () => {
      for (let i = 0; i < 3; i++) {
        await insert(`c1-${i}`, { fromPublicKey: 'channel-1', timestamp: 600 + i }, 'src-a');
      }
      const rows = await repo.getChannelMessages(1, 2, 'src-a');
      expect(rows.map(r => r.id)).toEqual(['c1-2', 'c1-1']);
    });
  });

  describe('getChannelMessageCounts', () => {
    it('returns an accurate per-channel total, source-scoped, ignoring the pool cap', async () => {
      const insert = (id: string, from: string, to: string | null, ts: number, src: string) =>
        repo.insertMessage(
          { id, fromPublicKey: from, toPublicKey: to, text: id, timestamp: ts, createdAt: ts },
          src,
        );
      // channel 0: 3 (2 received + 1 legacy broadcast). channel 1: 1. DM: excluded.
      await insert('a', 'channel-0', null, 1, 'src-a');
      await insert('b', 'channel-0', null, 2, 'src-a');
      await insert('c', 'x'.repeat(64), null, 3, 'src-a'); // channel-0 legacy
      await insert('d', 'channel-1', null, 4, 'src-a');
      await insert('e', 'cafe'.repeat(16), 'beef'.repeat(16), 5, 'src-a'); // DM
      // Other source must not leak into the counts.
      await insert('f', 'channel-1', null, 6, 'src-b');

      const counts = await repo.getChannelMessageCounts([0, 1, 2], 'src-a');
      expect(counts).toEqual({ 0: 3, 1: 1, 2: 0 });
    });
  });

  describe('getChannelLatestTimestamps (#3703)', () => {
    it('returns the max timestamp per channel, source-scoped, omitting empty channels', async () => {
      const insert = (id: string, from: string, to: string | null, ts: number, src: string) =>
        repo.insertMessage(
          { id, fromPublicKey: from, toPublicKey: to, text: id, timestamp: ts, createdAt: ts },
          src,
        );
      // channel 0: newest at ts 30 (incl. a legacy broadcast). channel 1: ts 40.
      await insert('a', 'channel-0', null, 10, 'src-a');
      await insert('b', 'x'.repeat(64), null, 30, 'src-a'); // channel-0 legacy, newest
      await insert('c', 'channel-1', null, 40, 'src-a');
      // Same channel, other source must not leak (would otherwise push ch1 to 99).
      await insert('d', 'channel-1', null, 99, 'src-b');

      const latest = await repo.getChannelLatestTimestamps([0, 1, 2], 'src-a');
      // Channel 2 has no messages and is omitted entirely.
      expect(latest).toEqual({ 0: 30, 1: 40 });
    });
  });

  // getConversationMessages returns one DM peer's full backlog, independent of
  // the shared recent-tail — the fix for #6186 (DMs dropping out of the window).
  describe('getConversationMessages (#6186)', () => {
    const self = 'aa'.repeat(32);       // 64-hex local key
    const peerFull = 'bb'.repeat(32);   // peer full key (outbound / contacts)
    const peerPrefix = 'bb'.repeat(6);  // 12-hex inbound sender prefix
    const otherFull = 'cc'.repeat(32);
    const insert = (
      id: string,
      fields: { from: string; to?: string | null; ts: number; messageType?: string },
      sourceId: string,
    ) =>
      repo.insertMessage(
        {
          id, fromPublicKey: fields.from, toPublicKey: fields.to ?? null, text: id,
          timestamp: fields.ts, createdAt: fields.ts, messageType: fields.messageType ?? null,
        },
        sourceId,
      );

    it('matches the peer on either endpoint, prefix-aware, source-scoped', async () => {
      await insert('out', { from: self, to: peerFull, ts: 100 }, 'src-a');     // outbound, exact on to
      await insert('in', { from: peerPrefix, to: self, ts: 110 }, 'src-a');    // inbound, prefix on from
      await insert('other', { from: self, to: otherFull, ts: 120 }, 'src-a');  // different peer
      await insert('chan', { from: 'channel-1', to: null, ts: 130 }, 'src-a'); // channel traffic
      await insert('room', { from: self, to: peerFull, ts: 140, messageType: 'room_post' }, 'src-a'); // room post
      await insert('leak', { from: self, to: peerFull, ts: 150 }, 'src-b');    // other source

      const rows = await repo.getConversationMessages(peerFull, 100, 'src-a');
      expect(rows.map(r => r.id).sort()).toEqual(['in', 'out']);
    });

    it('returns newest-first by createdAt and honors limit + offset', async () => {
      for (let i = 0; i < 5; i++) {
        await insert(`m${i}`, {
          from: i % 2 === 0 ? self : peerPrefix,
          to: i % 2 === 0 ? peerFull : self,
          ts: 200 + i,
        }, 'src-a');
      }
      const first = await repo.getConversationMessages(peerFull, 2, 'src-a', 0);
      expect(first.map(r => r.id)).toEqual(['m4', 'm3']);
      const second = await repo.getConversationMessages(peerFull, 2, 'src-a', 2);
      expect(second.map(r => r.id)).toEqual(['m2', 'm1']);
    });

    it('matches when the selected key is itself a prefix', async () => {
      await insert('out', { from: self, to: peerFull, ts: 300 }, 'src-a'); // to is full
      await insert('in', { from: peerPrefix, to: self, ts: 310 }, 'src-a'); // from is prefix
      const rows = await repo.getConversationMessages(peerPrefix, 100, 'src-a');
      expect(rows.map(r => r.id).sort()).toEqual(['in', 'out']);
    });

    // The exact regression: a DM survives 100+ newer channel messages.
    it('returns a DM buried under newer channel traffic', async () => {
      await insert('dm-old', { from: peerPrefix, to: self, ts: 1 }, 'src-a');
      for (let i = 0; i < 150; i++) {
        await insert(`chan-${i}`, { from: 'channel-1', to: null, ts: 100 + i }, 'src-a');
      }
      const rows = await repo.getConversationMessages(peerFull, 100, 'src-a');
      expect(rows.map(r => r.id)).toEqual(['dm-old']);
    });
  });

  describe('getDmConversationEndpoints (#6186)', () => {
    const self = 'aa'.repeat(32);
    const peerFull = 'bb'.repeat(32);
    const peerPrefix = 'bb'.repeat(6);
    const insert = (
      id: string,
      fields: { from: string; to?: string | null; ts: number; messageType?: string; reactionEmoji?: string },
      sourceId: string,
    ) =>
      repo.insertMessage(
        {
          id, fromPublicKey: fields.from, toPublicKey: fields.to ?? null, text: id,
          timestamp: fields.ts, createdAt: fields.ts,
          messageType: fields.messageType ?? null, reactionEmoji: fields.reactionEmoji ?? null,
        },
        sourceId,
      );

    it('groups DM endpoints with latest time; excludes channels/rooms/reactions; source-scoped', async () => {
      await insert('out', { from: self, to: peerFull, ts: 100 }, 'src-a');
      await insert('in', { from: peerPrefix, to: self, ts: 150 }, 'src-a');
      await insert('chan', { from: 'channel-1', to: null, ts: 160 }, 'src-a');
      await insert('room', { from: self, to: peerFull, ts: 170, messageType: 'room_post' }, 'src-a');
      await insert('react', { from: self, to: peerFull, ts: 180, reactionEmoji: '👍' }, 'src-a');
      await insert('leak', { from: self, to: peerFull, ts: 190 }, 'src-b');

      const rows = await repo.getDmConversationEndpoints('src-a');
      const groups = rows.map(r => `${r.fromPublicKey}|${r.toPublicKey}|${r.lastMessageAt}`).sort();
      expect(groups).toEqual([`${peerPrefix}|${self}|150`, `${self}|${peerFull}|100`].sort());
    });
  });

  // getRoomMessages / getRoomStats back the Rooms-view fix (same #6186 window bug).
  describe('getRoomMessages (#6186)', () => {
    const roomFull = 'dd'.repeat(32);
    const roomPrefix = 'dd'.repeat(6);
    const sender = 'ee'.repeat(32);
    const insert = (
      id: string,
      fields: { to?: string | null; ts: number; messageType?: string },
      sourceId: string,
    ) =>
      repo.insertMessage(
        {
          id, fromPublicKey: sender, toPublicKey: fields.to ?? null, text: id,
          timestamp: fields.ts, createdAt: 9_999_999, // createdAt deliberately uniform: order must use sender time
          messageType: fields.messageType ?? null,
        },
        sourceId,
      );

    it('returns room posts, prefix-aware, SENDER-time order, source-scoped', async () => {
      await insert('p1', { to: roomFull, ts: 300, messageType: 'room_post' }, 'src-a');
      await insert('p2', { to: roomPrefix, ts: 320, messageType: 'room_post' }, 'src-a'); // stored under a prefix
      await insert('dm', { to: roomFull, ts: 330 }, 'src-a');                              // not a room post
      await insert('other', { to: 'ff'.repeat(32), ts: 340, messageType: 'room_post' }, 'src-a');
      await insert('leak', { to: roomFull, ts: 350, messageType: 'room_post' }, 'src-b');

      const rows = await repo.getRoomMessages(roomFull, 100, 'src-a');
      expect(rows.map(r => r.id)).toEqual(['p2', 'p1']); // newest sender-time first
    });

    it('honors limit + offset in sender-time order', async () => {
      for (let i = 0; i < 4; i++) {
        await insert(`r${i}`, { to: roomFull, ts: 400 + i, messageType: 'room_post' }, 'src-a');
      }
      const first = await repo.getRoomMessages(roomFull, 2, 'src-a', 0);
      expect(first.map(r => r.id)).toEqual(['r3', 'r2']);
      const second = await repo.getRoomMessages(roomFull, 2, 'src-a', 2);
      expect(second.map(r => r.id)).toEqual(['r1', 'r0']);
    });
  });

  describe('getRoomStats (#6186)', () => {
    const roomFull = 'dd'.repeat(32);
    const sender = 'ee'.repeat(32);
    const insert = (
      id: string,
      fields: { to?: string | null; ts: number; messageType?: string; reactionEmoji?: string },
      sourceId: string,
    ) =>
      repo.insertMessage(
        {
          id, fromPublicKey: sender, toPublicKey: fields.to ?? null, text: id,
          timestamp: fields.ts, createdAt: fields.ts,
          messageType: fields.messageType ?? null, reactionEmoji: fields.reactionEmoji ?? null,
        },
        sourceId,
      );

    it('per-room count + latest sender time; excludes reactions/non-posts; source-scoped', async () => {
      await insert('p1', { to: roomFull, ts: 300, messageType: 'room_post' }, 'src-a');
      await insert('p2', { to: roomFull, ts: 360, messageType: 'room_post' }, 'src-a');
      await insert('react', { to: roomFull, ts: 380, messageType: 'room_post', reactionEmoji: '👍' }, 'src-a');
      await insert('dm', { to: 'ab'.repeat(32), ts: 390 }, 'src-a');
      await insert('leak', { to: roomFull, ts: 400, messageType: 'room_post' }, 'src-b');

      const stats = await repo.getRoomStats('src-a');
      expect(stats).toEqual([{ roomPublicKey: roomFull, count: 2, latest: 360, latestReceivedAt: 360 }]);
    });
  });
});

/**
 * Room-sync failure tracking (migration 157).
 *
 * The counter is persisted rather than held on the scheduler instance because
 * an in-memory one is wiped by every restart: a container that restarts hourly
 * would never reach the auto-disable threshold, and a stale password would go
 * on flooding the mesh across reboots.
 */
describe('MeshCoreRepository — room sync failure tracking', () => {
  let db: Database.Database;
  let repo: MeshCoreRepository;

  beforeEach(async () => {
    const t = createTestDb();
    db = t.sqlite;
    repo = new MeshCoreRepository(t.db, 'sqlite');
    await repo.upsertNode({ publicKey: 'room-a', advType: 3 }, 'src-a');
    await repo.setRoomSyncConfig('src-a', 'room-a', {
      roomSyncEnabled: true,
      roomSyncIntervalMinutes: 60,
    });
  });

  afterEach(() => {
    db.close();
  });

  it('starts a room at zero failures with no recorded error', async () => {
    const config = await repo.getRoomSyncConfig('src-a', 'room-a');
    expect(config).toMatchObject({ enabled: true, failureCount: 0, lastError: null });
  });

  it('increments the counter and returns the running total', async () => {
    expect(await repo.recordRoomSyncFailure('src-a', 'room-a', 'no_reply')).toBe(1);
    expect(await repo.recordRoomSyncFailure('src-a', 'room-a', 'no_reply')).toBe(2);

    const config = await repo.getRoomSyncConfig('src-a', 'room-a');
    expect(config).toMatchObject({ failureCount: 2, lastError: 'no_reply' });
  });

  it('stamps lastRoomSyncAt on a FAILED attempt', async () => {
    // The bug: only successes advanced the clock, so a room with a stale saved
    // password stayed permanently overdue and was retried on every 60s tick.
    await repo.recordRoomSyncFailure('src-a', 'room-a', 'no_reply');

    const row = db.prepare(
      `SELECT lastRoomSyncAt FROM meshcore_nodes WHERE publicKey = 'room-a' AND sourceId = 'src-a'`,
    ).get() as { lastRoomSyncAt: number | null };
    expect(row.lastRoomSyncAt).toBeGreaterThan(0);
  });

  it('recordRoomLoginOk stamps "joined" for this source only, and a failure never does (#6408)', async () => {
    await repo.upsertNode({ publicKey: 'room-a', advType: 3 }, 'src-b');
    const read = (src: string) => (db.prepare(
      `SELECT lastRoomLoginOkAt FROM meshcore_nodes WHERE publicKey = 'room-a' AND sourceId = ?`,
    ).get(src) as { lastRoomLoginOkAt: number | null }).lastRoomLoginOkAt;

    await repo.recordRoomSyncFailure('src-a', 'room-a', 'no_reply');
    expect(read('src-a')).toBeNull();

    await repo.recordRoomLoginOk('src-a', 'room-a');
    expect(read('src-a')).toBeGreaterThan(0);
    expect(read('src-b')).toBeNull();
    await expect(repo.recordRoomLoginOk('', 'room-a')).rejects.toThrow(/sourceId/);
  });

  it('recordRoomClear / getRoomClearAt persist the clear per source (#6579)', async () => {
    await repo.upsertNode({ publicKey: 'room-a', advType: 3 }, 'src-b');
    expect(await repo.getRoomClearAt('src-a', 'room-a')).toBeNull();

    await repo.recordRoomClear('src-a', 'room-a', 1_763_000_000_000);
    expect(await repo.getRoomClearAt('src-a', 'room-a')).toBe(1_763_000_000_000);
    expect(await repo.getRoomClearAt('src-b', 'room-a')).toBeNull();
    expect((await repo.getRoomSyncConfig('src-a', 'room-a'))?.lastClearAt).toBe(1_763_000_000_000);
    // Leaves the sync settings alone.
    expect((await repo.getRoomSyncConfig('src-a', 'room-a'))?.enabled).toBe(true);
    await expect(repo.recordRoomClear('', 'room-a')).rejects.toThrow(/sourceId/);
    await expect(repo.getRoomClearAt('', 'room-a')).rejects.toThrow(/sourceId/);
  });

  it('leaves auto-sync on unless explicitly asked to disable it', async () => {
    await repo.recordRoomSyncFailure('src-a', 'room-a', 'no_reply');
    expect((await repo.getRoomSyncConfig('src-a', 'room-a'))?.enabled).toBe(true);

    await repo.recordRoomSyncFailure('src-a', 'room-a', 'rejected', { disable: true });
    expect((await repo.getRoomSyncConfig('src-a', 'room-a'))?.enabled).toBe(false);
  });

  it('clearRoomSyncFailure resets the count and the reason', async () => {
    await repo.recordRoomSyncFailure('src-a', 'room-a', 'rejected');
    await repo.clearRoomSyncFailure('src-a', 'room-a');

    expect(await repo.getRoomSyncConfig('src-a', 'room-a')).toMatchObject({
      failureCount: 0,
      lastError: null,
    });
  });

  it('scopes failure state by sourceId — the same room under two sources is independent', async () => {
    await repo.upsertNode({ publicKey: 'room-a', advType: 3 }, 'src-b');
    await repo.setRoomSyncConfig('src-b', 'room-a', { roomSyncEnabled: true });

    await repo.recordRoomSyncFailure('src-a', 'room-a', 'rejected', { disable: true });

    expect(await repo.getRoomSyncConfig('src-b', 'room-a')).toMatchObject({
      enabled: true,
      failureCount: 0,
      lastError: null,
    });
  });

  it('requires a sourceId', async () => {
    // All four room-sync writers are update-only, so a missing sourceId would
    // match nothing and the caller would believe the write landed.
    await expect(repo.recordRoomSyncFailure('', 'room-a', 'no_reply')).rejects.toThrow(/sourceId/);
    await expect(repo.clearRoomSyncFailure('', 'room-a')).rejects.toThrow(/sourceId/);
    await expect(repo.setRoomSyncConfig('', 'room-a', { roomSyncEnabled: false })).rejects.toThrow(/sourceId/);
    await expect(repo.updateLastRoomSyncAt('', 'room-a')).rejects.toThrow(/sourceId/);
  });
});
