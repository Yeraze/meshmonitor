import { describe, it, expect } from 'vitest';
import { indexNodeFields, mergeNodeFields } from './meshcoreNodeFieldMerge';
import type { MeshCoreNode } from '../components/MeshCore/hooks/useMeshCore';

const PK = 'aa'.repeat(32);
const node = (extra: Partial<MeshCoreNode>): MeshCoreNode => ({ publicKey: PK, name: 'n', advType: 1, ...extra });

describe('mergeNodeFields', () => {
  it('copies battery and first heard into missing or zero gaps', () => {
    const idx = indexNodeFields([node({ batteryMv: 4000, firstHeard: 5 })]);
    expect(mergeNodeFields({ publicKey: PK }, idx)).toMatchObject({ batteryMv: 4000, firstHeard: 5 });
    expect(mergeNodeFields({ publicKey: PK, firstHeard: 0 }, idx)).toMatchObject({ batteryMv: 4000, firstHeard: 5 });
    expect(mergeNodeFields({ publicKey: PK, batteryMv: 3, firstHeard: 9 }, idx)).toMatchObject({ batteryMv: 3, firstHeard: 9 });
  });
  it('node row wins for advert position, falling back per field', () => {
    const idx = indexNodeFields([node({ lastAdvertHadPosition: false })]);
    const c = mergeNodeFields({ publicKey: PK, lastAdvertHadPosition: true, positionSource: 'telemetry' }, idx);
    expect(c.lastAdvertHadPosition).toBe(false);
    expect(c.positionSource).toBe('telemetry');
  });
  it('skips advert position when the row has neither field', () => {
    const idx = indexNodeFields([node({})]);
    const c = { publicKey: PK, lastAdvertHadPosition: true };
    expect(mergeNodeFields(c, idx)).toBe(c);
  });
  it('merges signature true/false and leaves null unchecked', () => {
    expect(mergeNodeFields({ publicKey: PK }, indexNodeFields([node({ advertSignatureVerified: true })])).advertSignatureVerified).toBe(true);
    expect(mergeNodeFields({ publicKey: PK }, indexNodeFields([node({ advertSignatureVerified: false })])).advertSignatureVerified).toBe(false);
    const unchecked = mergeNodeFields({ publicKey: PK }, indexNodeFields([node({ advertSignatureVerified: null })]));
    expect(unchecked.advertSignatureVerified).toBeUndefined();
  });
  it('merges the persisted clock offset only when the node row carries one (#6281)', () => {
    const flagged = mergeNodeFields({ publicKey: PK }, indexNodeFields([node({ clockOffsetSeconds: 7200 })]));
    expect(flagged.clockOffsetSeconds).toBe(7200);
    const c = { publicKey: PK };
    expect(mergeNodeFields(c, indexNodeFields([node({ clockOffsetSeconds: null })]))).toBe(c);
  });
  it('honours a field subset (DM view does not copy battery / first heard)', () => {
    const idx = indexNodeFields([node({ batteryMv: 4000, firstHeard: 5, advertSignatureVerified: false })]);
    const c = mergeNodeFields({ publicKey: PK }, idx, ['advertPosition', 'advertSignatureVerified']);
    expect(c.batteryMv).toBeUndefined();
    expect(c.firstHeard).toBeUndefined();
    expect(c.advertSignatureVerified).toBe(false);
  });
  it('matches public keys case-insensitively and ignores zero firstHeard', () => {
    const idx = indexNodeFields([
      node({ publicKey: PK.toLowerCase(), batteryMv: 3880, firstHeard: 0, clockOffsetSeconds: 600 }),
    ]);
    const merged = mergeNodeFields({ publicKey: PK.toUpperCase() }, idx);
    expect(merged.batteryMv).toBe(3880);
    expect(merged.clockOffsetSeconds).toBe(600);
    expect(merged.firstHeard).toBeUndefined();
    expect(idx.firstHeard.size).toBe(0);
  });
});
