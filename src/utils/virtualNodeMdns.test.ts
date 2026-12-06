import { describe, it, expect } from 'vitest';
import {
  buildMeshtasticAnnouncement,
  isVirtualNodeAnnounceEnabled,
  MAX_DNS_LABEL_BYTES,
  MM_VN_SUFFIX,
  withVirtualNodeSuffix,
} from './virtualNodeMdns';

const bytes = (s: string) => new TextEncoder().encode(s).length;

describe('withVirtualNodeSuffix', () => {
  it('appends the suffix', () => {
    expect(withVirtualNodeSuffix('Home Base')).toBe('Home Base (MM Virtual Node)');
  });

  it('falls back to MeshMonitor for an empty name', () => {
    expect(withVirtualNodeSuffix('   ')).toBe('MeshMonitor (MM Virtual Node)');
    expect(withVirtualNodeSuffix(null)).toBe('MeshMonitor (MM Virtual Node)');
  });

  it('shortens a long name to fit one DNS label and keeps the suffix whole', () => {
    const out = withVirtualNodeSuffix('x'.repeat(200));
    expect(bytes(out)).toBe(MAX_DNS_LABEL_BYTES);
    expect(out.endsWith(MM_VN_SUFFIX)).toBe(true);
  });

  it('never splits a multi-byte character', () => {
    // 4 bytes each; the budget (63 - 18 = 45) is not a multiple of 4.
    const out = withVirtualNodeSuffix('🛰️'.repeat(0) + '😀'.repeat(30));
    expect(bytes(out)).toBeLessThanOrEqual(MAX_DNS_LABEL_BYTES);
    expect(out).toBe('😀'.repeat(11) + MM_VN_SUFFIX);
    expect(out).not.toContain('�');
  });

  it('does not leave a space before the suffix after cutting', () => {
    const out = withVirtualNodeSuffix('a'.repeat(44) + ' bcdef');
    expect(out).toBe('a'.repeat(44) + MM_VN_SUFFIX);
  });
});

describe('isVirtualNodeAnnounceEnabled', () => {
  it.each([
    [{ announce: true, allowAdminCommands: false }, true],
    [{ announce: true, allowAdminCommands: true }, true],
    [{ announce: false, allowAdminCommands: false }, false],
    [{ announce: false, allowAdminCommands: true }, false],
    [{ allowAdminCommands: false }, true],
    [{}, true],
    [{ allowAdminCommands: true }, false],
  ])('%j -> %s', (vn, expected) => {
    expect(isVirtualNodeAnnounceEnabled(vn)).toBe(expected);
  });

  it('is off with no Virtual Node settings at all', () => {
    expect(isVirtualNodeAnnounceEnabled(undefined)).toBe(false);
    expect(isVirtualNodeAnnounceEnabled(null)).toBe(false);
  });
});

describe('buildMeshtasticAnnouncement', () => {
  it('uses the source name until the radio is known, and sends no id', () => {
    expect(buildMeshtasticAnnouncement({ sourceName: 'Home Base' })).toEqual({
      name: 'Home Base (MM Virtual Node)',
      txt: { shortname: 'Home Base (MM Virtual Node)', via: 'meshmonitor' },
    });
  });

  it('uses the radio short name and id once known', () => {
    expect(buildMeshtasticAnnouncement({ sourceName: 'Home Base', shortName: 'BASE', nodeId: '!A1B2C3D4' })).toEqual({
      name: 'Home Base (MM Virtual Node)',
      txt: { shortname: 'BASE (MM Virtual Node)', id: '!a1b2c3d4', via: 'meshmonitor' },
    });
  });

  it('drops an id that is not a node id', () => {
    expect(buildMeshtasticAnnouncement({ sourceName: 'S', nodeId: 'garbage' }).txt.id).toBeUndefined();
  });
});
