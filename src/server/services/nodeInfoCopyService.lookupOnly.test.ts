/**
 * #6800 — a lookup-only MQTT source is a NodeInfo donor only.
 *  - never a copy target (manual or enrichment);
 *  - its public key never replaces a key the target already has, even when
 *    the field is picked by hand; other fields still copy, and the result says
 *    why the key was skipped;
 *  - a blank target key may be filled;
 *  - the enrichment analysis offers it as a donor, never as a target.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const getNode = vi.fn();
const upsertNode = vi.fn();
const getAllNodes = vi.fn();
const getAllSources = vi.fn();
// #6800 Phase 2B: per-broker keys. Default: none recorded.
const listKeys = vi.fn(async () => [] as Array<{ sourceId: string; nodeNum: number; broker: string; publicKey: string }>);
const listKeysForNode = vi.fn(async () => [] as Array<{ sourceId: string; nodeNum: number; broker: string; publicKey: string }>);

vi.mock('../../services/database.js', () => ({
  default: {
    nodes: {
      getNode: (...a: unknown[]) => getNode(...a),
      upsertNode: (...a: unknown[]) => upsertNode(...a),
      getAllNodes: (...a: unknown[]) => getAllNodes(...a),
    },
    lookupOnlyNodeKeys: {
      listKeys: (...a: unknown[]) => (listKeys as (...x: unknown[]) => unknown)(...a),
      listKeysForNode: (...a: unknown[]) => (listKeysForNode as (...x: unknown[]) => unknown)(...a),
    },
    sources: {
      getAllSources: (...a: unknown[]) => getAllSources(...a),
      getSource: async (id: string) => (await getAllSources()).find((x: { id: string }) => x.id === id) ?? null,
    },
  },
}));
vi.mock('../sourceManagerRegistry.js', () => ({ sourceManagerRegistry: { getManager: () => null } }));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const {
  copyNodeInfo, findCopyCandidates, LookupOnlyTargetError, compareNodeInfoDonors, lookupOnlyKeysDisagree,
} = await import('./nodeInfoCopyService.js');
const { analyzeEnrichment } = await import('./nodeInfoEnrichmentService.js');
const { syncLookupOnlySourceIds, resetLookupOnlySourceIdsForTest } = await import('../../db/lookupOnlySourceIds.js');

const SOURCES = [
  { id: 'radio', name: 'Radio', type: 'meshtastic_tcp', config: {}, enabled: true },
  { id: 'lookup', name: 'CA feed', type: 'mqtt_bridge', config: { lookupOnly: true }, enabled: true },
];
const NUM = 0x383c3519;

const DONOR = {
  nodeNum: NUM, nodeId: '!383c3519', longName: 'Real Name', shortName: 'REAL', hwModel: 43, role: 2,
  macaddr: 'aabbccddeeff', publicKey: 'feedkey', hasPKC: true, firmwareVersion: '2.7.4', updatedAt: 2,
};

function wire(donor: unknown, target: unknown) {
  getNode.mockReset();
  upsertNode.mockReset().mockResolvedValue(undefined);
  getNode.mockImplementation(async (_n: number, src: string) => (src === 'lookup' ? donor : target));
}

beforeEach(() => {
  syncLookupOnlySourceIds(SOURCES);
  getAllSources.mockResolvedValue(SOURCES);
  listKeys.mockReset().mockResolvedValue([]);
  listKeysForNode.mockReset().mockResolvedValue([]);
});
afterEach(() => resetLookupOnlySourceIdsForTest());

describe('copyNodeInfo — lookup-only donor (#6800)', () => {
  it('refuses a lookup-only source as the target', async () => {
    wire(DONOR, DONOR);
    await expect(copyNodeInfo(NUM, 'radio', 'lookup')).rejects.toBeInstanceOf(LookupOnlyTargetError);
    expect(upsertNode).not.toHaveBeenCalled();
  });

  it('never replaces an existing key, even when picked by hand; other fields still copy', async () => {
    wire(DONOR, { ...DONOR, longName: 'Node !383c3519', publicKey: 'radiokey', hasPKC: true, updatedAt: 1 });
    const res = await copyNodeInfo(NUM, 'lookup', 'radio', false, ['longName', 'publicKey', 'hasPKC']);
    expect(res.copiedFields).toEqual(['longName']);
    expect(res.skippedFields).toEqual([{ field: 'publicKey', reason: 'LOOKUP_ONLY_KEY_PROTECTED' }]);
    const [written] = upsertNode.mock.calls[0];
    expect(written.publicKey).toBeUndefined();
    expect(written.longName).toBe('Real Name');
  });

  it('reports the key skip even when nothing else copies', async () => {
    wire(DONOR, { ...DONOR, publicKey: 'radiokey' });
    const res = await copyNodeInfo(NUM, 'lookup', 'radio', false, ['publicKey']);
    expect(res.copiedFields).toEqual([]);
    expect(res.skippedFields?.[0].field).toBe('publicKey');
    expect(upsertNode).not.toHaveBeenCalled();
  });

  it('fills a blank key', async () => {
    wire(DONOR, { nodeNum: NUM, nodeId: '!383c3519', longName: 'Real Name', publicKey: null, hasPKC: null });
    const res = await copyNodeInfo(NUM, 'lookup', 'radio');
    expect(res.copiedFields).toContain('publicKey');
    expect(res.skippedFields).toBeUndefined();
    expect(upsertNode.mock.calls[0][0].publicKey).toBe('feedkey');
  });

  it('blocks the key from the stored config even when the id set is stale', async () => {
    wire(DONOR, { ...DONOR, publicKey: 'radiokey' });
    resetLookupOnlySourceIdsForTest();
    const res = await copyNodeInfo(NUM, 'lookup', 'radio', false, ['publicKey']);
    expect(res.copiedFields).toEqual([]);
    expect(res.skippedFields?.[0].reason).toBe('LOOKUP_ONLY_KEY_PROTECTED');
  });

  it('does not touch keys when the donor is a normal source', async () => {
    wire(DONOR, { ...DONOR, publicKey: 'radiokey' });
    getNode.mockImplementation(async (_n: number, src: string) => (src === 'radio' ? DONOR : { ...DONOR, publicKey: 'otherkey' }));
    const res = await copyNodeInfo(NUM, 'radio', 'other', false, ['publicKey']);
    expect(res.copiedFields).toEqual(['publicKey']);
  });

  it('marks lookup-only candidates for the Copy NodeInfo modal', async () => {
    wire(DONOR, DONOR);
    const candidates = await findCopyCandidates(NUM, 'radio');
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ sourceId: 'lookup', lookupOnly: true });
  });
});

describe('analyzeEnrichment — lookup-only source (#6800)', () => {
  it('offers the lookup-only row as a donor, never as a target, and reads it by name', async () => {
    getAllNodes.mockResolvedValue([
      { ...DONOR, sourceId: 'lookup', firmwareVersion: null },
      { nodeNum: NUM, nodeId: '!383c3519', longName: 'Real Name', shortName: null, hwModel: 0, role: null,
        macaddr: null, publicKey: null, hasPKC: null, firmwareVersion: '2.7.5', updatedAt: 3, sourceId: 'radio' },
    ]);
    const analysis = await analyzeEnrichment(undefined);
    // An explicit source list, because an ALL_SOURCES read leaves lookup-only rows out.
    expect(getAllNodes).toHaveBeenCalledWith(['radio', 'lookup']);
    expect(analysis.nodes).toHaveLength(1);
    const targets = analysis.nodes[0].targets;
    expect(targets.map((t) => t.targetSourceId)).toEqual(['radio']);
    expect(targets[0].donorSourceId).toBe('lookup');
    expect(targets[0].fillableFields).toContain('publicKey');
  });
});

// ---------------------------------------------------------------------------
// #6800 Phase 2: donor ranking, lookup-only key agreement, provenance.
// ---------------------------------------------------------------------------

const SOURCES_2 = [
  { id: 'radio', name: 'Radio', type: 'meshtastic_tcp', config: {}, enabled: true },
  { id: 'radio2', name: 'Radio 2', type: 'meshtastic_tcp', config: {}, enabled: true },
  { id: 'lookup', name: 'CA feed', type: 'mqtt_bridge', config: { lookupOnly: true }, enabled: true },
  { id: 'lookup2', name: 'US feed', type: 'mqtt_bridge', config: { lookupOnly: true }, enabled: true },
];

/** Serve rows by source id; a missing id means the source has no row. */
function wireRows(rows: Record<string, unknown>) {
  getNode.mockReset();
  upsertNode.mockReset().mockResolvedValue(undefined);
  getNode.mockImplementation(async (_n: number, src: string) => rows[src] ?? null);
}

const BLANK_TARGET = {
  nodeNum: NUM, nodeId: '!383c3519', longName: null, shortName: null, hwModel: null, role: null,
  macaddr: null, publicKey: null, hasPKC: null, firmwareVersion: null, updatedAt: 1,
};

describe('compareNodeInfoDonors (#6800 Phase 2)', () => {
  const sort = (xs: Array<{ id: string; lookupOnly: boolean; fieldsFilled: number; updatedAt: unknown }>) =>
    [...xs].sort(compareNodeInfoDonors).map((x) => x.id);

  it('ranks any real source before any lookup-only source', () => {
    expect(sort([
      { id: 'lookupFull', lookupOnly: true, fieldsFilled: 8, updatedAt: 9_000 },
      { id: 'realSparse', lookupOnly: false, fieldsFilled: 1, updatedAt: 1 },
    ])).toEqual(['realSparse', 'lookupFull']);
  });

  it('ranks lookup-only sources freshness first, then filled fields', () => {
    expect(sort([
      { id: 'oldFull', lookupOnly: true, fieldsFilled: 8, updatedAt: 1_000 },
      { id: 'newSparse', lookupOnly: true, fieldsFilled: 2, updatedAt: 2_000 },
      { id: 'newFull', lookupOnly: true, fieldsFilled: 5, updatedAt: 2_000 },
    ])).toEqual(['newFull', 'newSparse', 'oldFull']);
  });

  it('keeps real sources on most fields, then newer', () => {
    expect(sort([
      { id: 'newSparse', lookupOnly: false, fieldsFilled: 2, updatedAt: 2_000 },
      { id: 'oldFull', lookupOnly: false, fieldsFilled: 8, updatedAt: 1_000 },
      { id: 'newFull', lookupOnly: false, fieldsFilled: 8, updatedAt: 3_000 },
    ])).toEqual(['newFull', 'oldFull', 'newSparse']);
  });

  it('coerces BIGINT-style updatedAt strings', () => {
    expect(sort([
      { id: 'a', lookupOnly: true, fieldsFilled: 1, updatedAt: '100' },
      { id: 'b', lookupOnly: true, fieldsFilled: 1, updatedAt: '200' },
    ])).toEqual(['b', 'a']);
  });
});

describe('lookupOnlyKeysDisagree (#6800 Phase 2)', () => {
  it('is true only for two or more distinct non-blank keys', () => {
    expect(lookupOnlyKeysDisagree([{ publicKey: 'a' }, { publicKey: 'b' }])).toBe(true);
    expect(lookupOnlyKeysDisagree([{ publicKey: 'a' }, { publicKey: 'a' }])).toBe(false);
    expect(lookupOnlyKeysDisagree([{ publicKey: 'a' }, { publicKey: null }, { publicKey: '' }, null])).toBe(false);
    expect(lookupOnlyKeysDisagree([])).toBe(false);
  });

  it('counts per-broker keys (#6800 Phase 2B)', () => {
    expect(lookupOnlyKeysDisagree([{ publicKey: 'a' }], ['a', 'b'])).toBe(true);
    expect(lookupOnlyKeysDisagree([], ['a', 'b'])).toBe(true);
    expect(lookupOnlyKeysDisagree([{ publicKey: 'a' }], ['a', '', null])).toBe(false);
  });
});

describe('two brokers of ONE lookup-only source disagree (#6800 Phase 2B)', () => {
  const brokerRows = [
    { sourceId: 'lookup', nodeNum: NUM, broker: 'mqtt://a.example:1883', publicKey: 'feedkey' },
    { sourceId: 'lookup', nodeNum: NUM, broker: 'mqtts://b.example:8883', publicKey: 'otherkey' },
  ];
  const BLANK = { nodeNum: NUM, nodeId: '!383c3519', longName: null, shortName: null, publicKey: null, hasPKC: null, updatedAt: 1 };

  it('copyNodeInfo skips the key with LOOKUP_ONLY_KEY_CONFLICT; other blanks copy', async () => {
    wire(DONOR, BLANK);
    listKeysForNode.mockResolvedValue(brokerRows);
    const res = await copyNodeInfo(NUM, 'lookup', 'radio');
    expect(res.skippedFields).toEqual([{ field: 'publicKey', reason: 'LOOKUP_ONLY_KEY_CONFLICT' }]);
    expect(res.copiedFields).toContain('longName');
    expect(upsertNode.mock.calls[0][0].publicKey).toBeUndefined();
    // Read across every lookup-only source, for this node only.
    expect(listKeysForNode).toHaveBeenCalledWith(['lookup'], NUM);
  });

  it('copyNodeInfo copies the key when every broker agrees', async () => {
    wire(DONOR, BLANK);
    listKeysForNode.mockResolvedValue([brokerRows[0], { ...brokerRows[1], publicKey: 'feedkey' }]);
    const res = await copyNodeInfo(NUM, 'lookup', 'radio');
    expect(res.copiedFields).toContain('publicKey');
  });

  it('findCopyCandidates flags the lookup-only candidate', async () => {
    wire(DONOR, BLANK);
    listKeysForNode.mockResolvedValue(brokerRows);
    const candidates = await findCopyCandidates(NUM, 'radio');
    expect(candidates.find((c) => c.sourceId === 'lookup')?.keyConflict).toBe(true);
  });

  it('analyzeEnrichment flags it, batch-loading keys once', async () => {
    getAllNodes.mockResolvedValue([
      { ...BLANK, sourceId: 'radio' },
      { ...DONOR, sourceId: 'lookup' },
    ]);
    listKeys.mockResolvedValue(brokerRows);
    const analysis = await analyzeEnrichment(undefined);
    const t = analysis.nodes[0].targets[0];
    expect(t.donorSourceId).toBe('lookup');
    expect(t.keyConflict).toBe(true);
    expect(t.fillableFields).not.toContain('publicKey');
    expect(analysis.summary.keyConflictCount).toBe(1);
    expect(listKeys).toHaveBeenCalledTimes(1);
    expect(listKeys).toHaveBeenCalledWith(['lookup'], [NUM]);
  });
});

describe('copyNodeInfo — lookup-only key agreement (#6800 Phase 2)', () => {
  beforeEach(() => {
    syncLookupOnlySourceIds(SOURCES_2);
    getAllSources.mockResolvedValue(SOURCES_2);
  });

  it('skips the key with LOOKUP_ONLY_KEY_CONFLICT when the feeds disagree; other blanks copy', async () => {
    wireRows({ lookup: DONOR, lookup2: { ...DONOR, publicKey: 'otherkey' }, radio: BLANK_TARGET });
    const res = await copyNodeInfo(NUM, 'lookup', 'radio');
    expect(res.skippedFields).toEqual([{ field: 'publicKey', reason: 'LOOKUP_ONLY_KEY_CONFLICT' }]);
    expect(res.copiedFields).toEqual(expect.arrayContaining(['longName', 'shortName', 'hwModel']));
    expect(res.copiedFields).not.toContain('publicKey');
    expect(res.copiedFields).not.toContain('hasPKC');
    const [written] = upsertNode.mock.calls[0];
    expect(written.publicKey).toBeUndefined();
    expect(written.hasPKC).toBeUndefined();
  });

  it('copies the key into a blank target when the feeds agree', async () => {
    wireRows({ lookup: DONOR, lookup2: { ...DONOR, updatedAt: 1 }, radio: BLANK_TARGET });
    const res = await copyNodeInfo(NUM, 'lookup', 'radio');
    expect(res.copiedFields).toContain('publicKey');
    expect(res.skippedFields).toBeUndefined();
    expect(upsertNode.mock.calls[0][0].publicKey).toBe('feedkey');
  });

  it('still blocks the key on conflict when picked by hand', async () => {
    wireRows({ lookup: DONOR, lookup2: { ...DONOR, publicKey: 'otherkey' }, radio: BLANK_TARGET });
    const res = await copyNodeInfo(NUM, 'lookup', 'radio', false, ['publicKey', 'hasPKC']);
    expect(res.copiedFields).toEqual([]);
    expect(res.skippedFields).toEqual([{ field: 'publicKey', reason: 'LOOKUP_ONLY_KEY_CONFLICT' }]);
    expect(upsertNode).not.toHaveBeenCalled();
  });

  it('ignores real sources in the agreement check', async () => {
    wireRows({ lookup: DONOR, radio2: { ...DONOR, publicKey: 'radiokey' }, radio: BLANK_TARGET });
    const res = await copyNodeInfo(NUM, 'lookup', 'radio');
    expect(res.copiedFields).toContain('publicKey');
  });

  it('flags lookup-only candidates on conflict and ranks real sources first', async () => {
    wireRows({
      radio2: { ...DONOR, publicKey: null, macaddr: null, firmwareVersion: null, updatedAt: 1 },
      lookup: { ...DONOR, updatedAt: 5 },
      lookup2: { ...DONOR, publicKey: 'otherkey', updatedAt: 9 },
      radio: BLANK_TARGET,
    });
    const candidates = await findCopyCandidates(NUM, 'radio');
    expect(candidates.map((c) => c.sourceId)).toEqual(['radio2', 'lookup2', 'lookup']);
    expect(candidates.map((c) => c.keyConflict)).toEqual([false, true, true]);
  });

  it('leaves keyConflict false when the feeds agree', async () => {
    wireRows({ lookup: DONOR, lookup2: DONOR, radio: BLANK_TARGET });
    const candidates = await findCopyCandidates(NUM, 'radio');
    expect(candidates.every((c) => c.keyConflict === false)).toBe(true);
  });
});

describe('analyzeEnrichment — ranking, key agreement, provenance (#6800 Phase 2)', () => {
  beforeEach(() => {
    syncLookupOnlySourceIds(SOURCES_2);
    getAllSources.mockResolvedValue(SOURCES_2);
  });

  const target = { ...BLANK_TARGET, sourceId: 'radio' };

  it('picks a real donor over a fuller lookup-only donor', async () => {
    getAllNodes.mockResolvedValue([
      target,
      { ...BLANK_TARGET, longName: 'Radio2 Name', updatedAt: 1, sourceId: 'radio2' },
      { ...DONOR, updatedAt: 99, sourceId: 'lookup' },
    ]);
    const analysis = await analyzeEnrichment(undefined);
    const t = analysis.nodes[0].targets.find((x) => x.targetSourceId === 'radio')!;
    expect(t.donorSourceId).toBe('radio2');
    expect(t.fillableFields).toEqual(['longName']);
  });

  it('between two lookup-only donors, the fresher wins', async () => {
    getAllNodes.mockResolvedValue([
      target,
      { ...DONOR, updatedAt: 10, sourceId: 'lookup' },
      { ...DONOR, firmwareVersion: null, macaddr: null, updatedAt: 20, sourceId: 'lookup2' },
    ]);
    const analysis = await analyzeEnrichment(undefined);
    const t = analysis.nodes[0].targets[0];
    expect(t.donorSourceId).toBe('lookup2');
    expect(t.donorUpdatedAt).toBe(20);
    expect(t.keyConflict).toBe(false);
  });

  it('drops publicKey and sets keyConflict when the feeds disagree', async () => {
    getAllNodes.mockResolvedValue([
      target,
      { ...DONOR, updatedAt: 20, sourceId: 'lookup' },
      { ...DONOR, publicKey: 'otherkey', updatedAt: 10, sourceId: 'lookup2' },
    ]);
    const analysis = await analyzeEnrichment(undefined);
    const t = analysis.nodes[0].targets[0];
    expect(t.donorSourceId).toBe('lookup');
    expect(t.keyConflict).toBe(true);
    expect(t.fillableFields).not.toContain('publicKey');
    expect(t.fillableFields).toContain('longName');
    expect(analysis.summary.keyConflictCount).toBe(1);
  });

  it('checks agreement across every lookup-only source, even ones the caller cannot read', async () => {
    getAllNodes.mockResolvedValue([
      target,
      { ...DONOR, updatedAt: 20, sourceId: 'lookup' },
      { ...DONOR, publicKey: 'otherkey', updatedAt: 10, sourceId: 'lookup2' },
    ]);
    const analysis = await analyzeEnrichment(['radio', 'lookup']);
    expect(analysis.nodes[0].targets[0].keyConflict).toBe(true);
  });

  it('skips a target whose only fillable field was the disputed key', async () => {
    getAllNodes.mockResolvedValue([
      { ...DONOR, publicKey: null, hasPKC: null, sourceId: 'radio' },
      { ...DONOR, updatedAt: 20, sourceId: 'lookup' },
      { ...DONOR, publicKey: 'otherkey', updatedAt: 10, sourceId: 'lookup2' },
    ]);
    const analysis = await analyzeEnrichment(undefined);
    expect(analysis.nodes).toHaveLength(0);
  });

  it('lists in fieldSources only sources inside allowedSourceIds', async () => {
    getAllNodes.mockResolvedValue([
      target,
      { ...BLANK_TARGET, longName: 'Real Name', updatedAt: 5, sourceId: 'radio2' },
      { ...DONOR, updatedAt: 20, sourceId: 'lookup' },
      { ...DONOR, updatedAt: 10, sourceId: 'lookup2' },
    ]);
    const all = (await analyzeEnrichment(undefined)).nodes[0].targets.find((x) => x.targetSourceId === 'radio')!;
    expect(all.donorSourceId).toBe('radio2');
    expect(all.fieldSources.longName).toEqual(['Radio 2', 'CA feed', 'US feed']);

    const limited = (await analyzeEnrichment(['radio', 'radio2', 'lookup'])).nodes[0].targets
      .find((x) => x.targetSourceId === 'radio')!;
    expect(limited.fieldSources.longName).toEqual(['Radio 2', 'CA feed']);
    expect(JSON.stringify(limited)).not.toContain('US feed');
  });
});
