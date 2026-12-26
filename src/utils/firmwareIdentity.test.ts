import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { crc32 as zlibCrc32 } from 'node:zlib';
import { classifyFirmwareIdentity, firmwareGeneration, nodeNumFromPublicKey } from './firmwareIdentity';
import { DEFAULT_NODE_FILTERS, isFirmware28Node, passesNodeFilters, toMeshtasticFilterSubject } from './nodeAdvancedFilter';

const raw = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 200) & 0xff));
const key = raw.toString('base64');
const derived = zlibCrc32(raw) >>> 0;

describe('firmware identity (#6950)', () => {
  it('derives the node number like zlib crc32, in either base64 alphabet', () => {
    expect(nodeNumFromPublicKey(key)).toBe(derived);
    expect(nodeNumFromPublicKey(raw.toString('base64url'))).toBe(derived);
  });

  it('stays free of Node-only APIs, because the browser imports it', () => {
    const code = readFileSync('src/utils/firmwareIdentity.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/\bBuffer\b|from '(node:)?(crypto|zlib)'/);
  });

  it('classifies by signature, then node number, then missing key', () => {
    expect(classifyFirmwareIdentity({ nodeNum: derived, publicKey: key })).toBe('v28');
    expect(classifyFirmwareIdentity({ nodeNum: derived, publicKey: key, hasXeddsaSigned: true })).toBe('signing');
    expect(classifyFirmwareIdentity({ nodeNum: 0x12345678, publicKey: key })).toBe('pre28');
    for (const publicKey of [undefined, null, '', 'AAAA', 'not base64!', raw.toString('hex')]) {
      expect(classifyFirmwareIdentity({ nodeNum: derived, publicKey })).toBe('unknown');
    }
  });

  it('prefers a readable reported version', () => {
    expect(firmwareGeneration({ nodeNum: 1, publicKey: key, firmwareVersion: '2.8.1.abc' })).toBe('v28');
    expect(firmwareGeneration({ nodeNum: 1, firmwareVersion: '2.7.15.abc' })).toBe('pre28');
    expect(firmwareGeneration({ nodeNum: derived, publicKey: key, firmwareVersion: 'custom' })).toBe('v28');
    expect(firmwareGeneration({ nodeNum: 1 })).toBe('unknown');
  });

  it('drives the node filter in both modes', () => {
    const sets = { nodesWithTelemetry: new Set<string>(), nodesWithWeather: new Set<string>(), nodesWithPKC: new Set<string>() };
    const newer = { nodeNum: derived, user: { id: '!a', longName: 'A', shortName: 'A', publicKey: key } } as any;
    const older = { ...newer, nodeNum: 5 };
    expect(isFirmware28Node(newer)).toBe(true);
    const pass = (n: any, filterMode: 'show' | 'hide') =>
      passesNodeFilters(toMeshtasticFilterSubject(n, sets), { ...DEFAULT_NODE_FILTERS, filterMode, showFirmware28: true });
    expect([pass(newer, 'show'), pass(older, 'show')]).toEqual([true, false]);
    expect([pass(newer, 'hide'), pass(older, 'hide')]).toEqual([false, true]);
  });
});
