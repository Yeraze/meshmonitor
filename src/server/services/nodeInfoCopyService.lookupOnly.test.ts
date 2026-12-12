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

vi.mock('../../services/database.js', () => ({
  default: {
    nodes: {
      getNode: (...a: unknown[]) => getNode(...a),
      upsertNode: (...a: unknown[]) => upsertNode(...a),
      getAllNodes: (...a: unknown[]) => getAllNodes(...a),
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

const { copyNodeInfo, findCopyCandidates, LookupOnlyTargetError } = await import('./nodeInfoCopyService.js');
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
