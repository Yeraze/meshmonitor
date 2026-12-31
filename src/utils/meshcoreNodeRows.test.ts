import { describe, it, expect } from 'vitest';
import {
  contactFromMeshCoreNode,
  hasValidMeshCorePosition,
  inferDbNodeOnDevice,
  mergeKnownContacts,
  mergeNodesAndContacts,
  meshcoreNodeSortKey,
  toMeshCoreFilterSubject,
  MESHCORE_NODE_EXPORT_COLUMNS,
  MESHCORE_NODE_SORT_FIELDS,
  MESHCORE_ROLE_FILTER_OPTIONS,
} from './meshcoreNodeRows';
import { sortByKey } from './nodeSort';

const PK = 'AB'.repeat(32);

describe('mergeNodesAndContacts', () => {
  it('carries battery, uptime, hops, position and first heard', () => {
    const [row] = mergeNodesAndContacts(
      [{ publicKey: PK, name: 'N', advType: 2, batteryMv: 4000, uptimeSecs: 5, firstHeard: 123 }],
      [{ publicKey: PK, pathLen: 2, latitude: 1, longitude: 2 }],
      new Set([PK.toLowerCase()]),
    );
    expect(row).toMatchObject({
      batteryMv: 4000, uptimeSecs: 5, pathLen: 2, latitude: 1, longitude: 2,
      firstHeard: 123, hasPosition: true, isIgnored: true, isMeshCore: true,
    });
  });
  it('builds a row from a contact only', () => {
    const [row] = mergeNodesAndContacts([], [{ publicKey: PK, advName: 'C', batteryMv: 3900 }]);
    expect(row).toMatchObject({ name: 'C', batteryMv: 3900, isIgnored: false });
  });
  it('marks DB-only nodes with valid coordinates as hasPosition=true and carries pathLen', () => {
    const [row] = mergeNodesAndContacts(
      [{ publicKey: PK, name: 'Hilltop', advType: 2, latitude: 37.42, longitude: -122.14, pathLen: 1 }],
      [],
    );
    expect(row).toMatchObject({
      name: 'Hilltop',
      latitude: 37.42,
      longitude: -122.14,
      hasPosition: true,
      pathLen: 1,
    });
  });
  it('marks DB-only nodes with Null Island or non-finite coordinates as hasPosition=false', () => {
    const rows = mergeNodesAndContacts(
      [
        { publicKey: '1'.repeat(64), name: 'NullIsland', advType: 2, latitude: 0, longitude: 0 },
        { publicKey: '2'.repeat(64), name: 'Junk', advType: 2, latitude: 999, longitude: -122 },
        { publicKey: '3'.repeat(64), name: 'NaNCoord', advType: 2, latitude: Number.NaN, longitude: -122 },
        { publicKey: '4'.repeat(64), name: 'NoCoord', advType: 2 },
      ],
      [],
    );
    expect(rows.map((r) => [r.name, r.hasPosition])).toEqual([
      ['NullIsland', false],
      ['Junk', false],
      ['NaNCoord', false],
      ['NoCoord', false],
    ]);
  });
  it('respects discardInvalidPositions=false for Null Island coordinates while still rejecting out-of-range junk', () => {
    expect(hasValidMeshCorePosition(0, 0, true)).toBe(false);
    expect(hasValidMeshCorePosition(0, 0, false)).toBe(true);
    expect(hasValidMeshCorePosition(999, 0, false)).toBe(false);
    const [row] = mergeNodesAndContacts(
      [{ publicKey: PK, name: 'ZeroZero', advType: 2, latitude: 0, longitude: 0, firstHeard: 0 }],
      [],
      undefined,
      false,
    );
    expect(row.hasPosition).toBe(true);
    expect(row.firstHeard).toBeUndefined();
  });
  it('deduplicates mixed-case public keys and preserves valid DB coordinates when contact lacks them', () => {
    const rows = mergeNodesAndContacts(
      [{ publicKey: PK.toLowerCase(), name: 'Hilltop', advType: 2, latitude: 37.42, longitude: -122.14 }],
      [{ publicKey: PK.toUpperCase(), advName: 'Hilltop', latitude: 0, longitude: 0 }],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ latitude: 37.42, longitude: -122.14, hasPosition: true });
  });
  it('normalizes numeric SQLite 0/1 advertSignatureVerified values', () => {
    const rows = mergeNodesAndContacts(
      [
        { publicKey: '1'.repeat(64), name: 'FailNum', advType: 2, advertSignatureVerified: 0 as unknown as boolean },
        { publicKey: '2'.repeat(64), name: 'OkNum', advType: 2, advertSignatureVerified: 1 as unknown as boolean },
      ],
      [],
    );
    expect(rows[0].advertSignatureFailed).toBe(true);
    expect(rows[1].advertSignatureFailed).toBe(false);
  });
});

describe('contactFromMeshCoreNode', () => {
  it('projects durable node fields into a MeshCoreContact without synthesizing onDevice or pathLen', () => {
    const c = contactFromMeshCoreNode({
      publicKey: PK,
      name: 'Hilltop',
      advType: 2,
      rssi: -82,
      snr: 6.5,
      batteryMv: 3920,
      latitude: 37.42,
      longitude: -122.14,
      lastAdvertHadPosition: true,
      positionSource: 'contact',
      advertSignatureVerified: 0 as unknown as boolean,
      clockOffsetSeconds: 420,
      positionSignFlipCorrected: true,
      reportedLatitude: -37.42,
      reportedLongitude: -122.14,
      positionIsOverride: true,
      positionOverrideEnabled: true,
      positionOverrideIsPrivate: false,
      pathLen: 2,
      firstHeard: 1_700_000_000_000,
      lastHeard: 1_700_000_500_000,
    });
    expect(c).toEqual({
      publicKey: PK,
      advName: 'Hilltop',
      name: 'Hilltop',
      advType: 2,
      rssi: -82,
      snr: 6.5,
      batteryMv: 3920,
      latitude: 37.42,
      longitude: -122.14,
      lastAdvertHadPosition: true,
      positionSource: 'contact',
      advertSignatureVerified: false,
      clockOffsetSeconds: 420,
      positionSignFlipCorrected: true,
      reportedLatitude: -37.42,
      reportedLongitude: -122.14,
      positionIsOverride: true,
      positionOverrideEnabled: true,
      positionOverrideIsPrivate: false,
      firstHeard: 1_700_000_000_000,
      lastSeen: 1_700_000_500_000,
    });
    expect('onDevice' in c).toBe(false);
    expect('pathLen' in c).toBe(false);
  });

  it('drops zero timestamps, supports displayName / forceDisplayName, and propagates explicit onDevice', () => {
    const c = contactFromMeshCoreNode(
      { publicKey: PK, name: '   ', advType: 1, lastHeard: 0, firstHeard: 0 },
      { displayName: PK.slice(0, 12), onDevice: false },
    );
    expect(c.advName).toBe(PK.slice(0, 12));
    expect(c.name).toBe(PK.slice(0, 12));
    expect(c.lastSeen).toBeUndefined();
    expect(c.firstHeard).toBeUndefined();
    expect(c.onDevice).toBe(false);

    const redacted = contactFromMeshCoreNode(
      { publicKey: PK, name: 'Cached Private Name', advType: 1 },
      { displayName: PK.slice(0, 12), forceDisplayName: true },
    );
    expect(redacted.advName).toBe(PK.slice(0, 12));
  });
});

describe('inferDbNodeOnDevice & mergeKnownContacts', () => {
  const SELF = 'f'.repeat(64);
  const RADIO = { publicKey: '1'.repeat(64), advName: 'Radio Peer', onDevice: true };
  const LOCAL_ONLY = { publicKey: SELF, advName: 'Me (local)', isLocal: true };
  const OFF_DEVICE = { publicKey: '2'.repeat(64), advName: 'Advert Only', onDevice: false };

  it('returns false only for a connected Companion with real radio contacts loaded (and never for self, local-only, off-device-only, offline, or Repeater)', () => {
    expect(inferDbNodeOnDevice({ isCompanion: true, connected: true, contacts: [RADIO], publicKey: PK, selfPublicKey: SELF })).toBe(false);
    expect(inferDbNodeOnDevice({ isCompanion: true, connected: true, contacts: [LOCAL_ONLY], publicKey: PK, selfPublicKey: SELF })).toBeUndefined();
    expect(inferDbNodeOnDevice({ isCompanion: true, connected: true, contacts: [LOCAL_ONLY, OFF_DEVICE], publicKey: PK, selfPublicKey: SELF })).toBeUndefined();
    expect(inferDbNodeOnDevice({ isCompanion: true, connected: true, contacts: [], publicKey: PK, selfPublicKey: SELF })).toBeUndefined();
    expect(inferDbNodeOnDevice({ isCompanion: true, connected: true, contacts: [RADIO], publicKey: SELF.toUpperCase(), selfPublicKey: SELF })).toBeUndefined();
    expect(inferDbNodeOnDevice({ isCompanion: true, connected: false, contacts: [RADIO], publicKey: PK, selfPublicKey: SELF })).toBeUndefined();
    expect(inferDbNodeOnDevice({ isCompanion: false, connected: true, contacts: [RADIO], publicKey: PK, selfPublicKey: SELF })).toBeUndefined();
  });

  it('mergeKnownContacts deduplicates case-insensitively with live contacts winning', () => {
    const merged = mergeKnownContacts(
      [RADIO],
      [
        { publicKey: RADIO.publicKey.toUpperCase(), name: 'Stale Name', advType: 1 },
        { publicKey: PK, name: 'DB Node', advType: 2 },
      ],
    );
    expect(merged.map((c) => c.advName)).toEqual(['Radio Peer', 'DB Node']);
  });
});

describe('meshcoreNodeSortKey', () => {
  const base = {
    publicKey: PK,
    name: 'x',
    hasName: true,
    hasPosition: false,
    isFavorite: false,
    isIgnored: false,
    isRepeaterNeighbor: false,
    isLocal: false,
    advertSignatureFailed: false,
    nameReuseSuspect: false,
    isMeshCore: true as const,
  };
  it('offers the 7 MeshCore fields', () => {
    expect(MESHCORE_NODE_SORT_FIELDS).toHaveLength(7);
  });
  it('lowercases public key (#6185) and defaults missing values', () => {
    expect(meshcoreNodeSortKey(base, 'id')).toBe(PK.toLowerCase());
    expect(meshcoreNodeSortKey(base, 'lastHeard')).toBe(0);
    expect(meshcoreNodeSortKey(base, 'snr')).toBe(-999);
    expect(meshcoreNodeSortKey(base, 'battery')).toBe(-1);
    expect(meshcoreNodeSortKey(base, 'uptime')).toBe(-1);
    expect(meshcoreNodeSortKey(base, 'hops')).toBe(999);
    expect(meshcoreNodeSortKey(base, 'shortName')).toBeUndefined();
  });
  it('sorts missing battery last when descending', () => {
    const rows = [base, { ...base, name: 'b', batteryMv: 3000 }];
    expect(sortByKey(rows, (r) => meshcoreNodeSortKey(r, 'battery'), 'desc').map((r) => r.name)).toEqual(['b', 'x']);
  });
});

describe('filter subject, export and roles', () => {
  const row = mergeNodesAndContacts([{ publicKey: PK, name: '', advType: 3 }], [])[0];
  it('maps role, unknown and hops', () => {
    expect(toMeshCoreFilterSubject(row)).toMatchObject({ role: 3, isUnknown: true, channel: -1, isIgnored: false });
  });
  it('exports battery in volts', () => {
    const cols = Object.fromEntries(MESHCORE_NODE_EXPORT_COLUMNS.map((c) => [c.key, c]));
    expect(cols.battery.value({ ...row, batteryMv: 4120 })).toBe('4.12');
    expect(cols.type.value(row)).toBe('Room Server');
    expect(cols.hops.value(row)).toBe('');
  });
  it('lists advType 0-4', () => {
    expect(MESHCORE_ROLE_FILTER_OPTIONS.map((o) => o.value)).toEqual([0, 1, 2, 3, 4]);
  });
});
