/**
 * @vitest-environment jsdom
 *
 * Type-filter and start-conversation helpers (#6709 / #6710).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  UNKNOWN_DESTINATION_TYPE,
  buildDestinationTypeOptions,
  destinationTypeKey,
  isLxmfDeliveryDestination,
  isReticulumDestinationHash,
  loadDestinationTypeFilter,
  saveDestinationTypeFilter,
} from './reticulumDestinationTypes';

describe('destinationTypeKey', () => {
  it('joins appName and aspects', () => {
    expect(destinationTypeKey({ appName: 'lxmf', aspects: 'delivery' })).toBe('lxmf.delivery');
    expect(destinationTypeKey({ appName: 'nomadnetwork', aspects: 'node' })).toBe('nomadnetwork.node');
  });

  it('returns just appName when aspects is null or blank', () => {
    expect(destinationTypeKey({ appName: 'rnstransport', aspects: null })).toBe('rnstransport');
    expect(destinationTypeKey({ appName: 'rnstransport', aspects: '  ' })).toBe('rnstransport');
  });

  it('buckets a null or blank appName as unknown', () => {
    expect(destinationTypeKey({ appName: null, aspects: 'delivery' })).toBe(UNKNOWN_DESTINATION_TYPE);
    expect(destinationTypeKey({ appName: '', aspects: null })).toBe(UNKNOWN_DESTINATION_TYPE);
  });
});

describe('buildDestinationTypeOptions', () => {
  it('counts each type and sorts by count, then name, with unknown last', () => {
    const opts = buildDestinationTypeOptions([
      { appName: null, aspects: null },
      { appName: null, aspects: null },
      { appName: null, aspects: null },
      { appName: 'nomadnetwork', aspects: 'node' },
      { appName: 'lxmf', aspects: 'delivery' },
      { appName: 'lxmf', aspects: 'delivery' },
      { appName: 'lxmf', aspects: 'propagation' },
    ]);
    expect(opts).toEqual([
      { key: 'lxmf.delivery', count: 2 },
      { key: 'lxmf.propagation', count: 1 },
      { key: 'nomadnetwork.node', count: 1 },
      { key: UNKNOWN_DESTINATION_TYPE, count: 3 },
    ]);
  });
});

describe('isLxmfDeliveryDestination', () => {
  it('is true only for lxmf.delivery', () => {
    expect(isLxmfDeliveryDestination({ appName: 'lxmf', aspects: 'delivery' })).toBe(true);
    expect(isLxmfDeliveryDestination({ appName: 'lxmf', aspects: 'propagation' })).toBe(false);
    expect(isLxmfDeliveryDestination({ appName: 'nomadnetwork', aspects: 'node' })).toBe(false);
    expect(isLxmfDeliveryDestination({ appName: null, aspects: null })).toBe(false);
  });
});

describe('isReticulumDestinationHash', () => {
  it('accepts 32 hex characters in any case, trimmed', () => {
    expect(isReticulumDestinationHash('ab'.repeat(16))).toBe(true);
    expect(isReticulumDestinationHash(` ${'AB'.repeat(16)} `)).toBe(true);
  });

  it('rejects the wrong length or non-hex input', () => {
    expect(isReticulumDestinationHash('ab'.repeat(15))).toBe(false);
    expect(isReticulumDestinationHash('ab'.repeat(17))).toBe(false);
    expect(isReticulumDestinationHash('zz'.repeat(16))).toBe(false);
    expect(isReticulumDestinationHash('')).toBe(false);
  });
});

describe('type filter storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('saves and restores per source', () => {
    saveDestinationTypeFilter('src-a', ['lxmf.delivery']);
    saveDestinationTypeFilter('src-b', ['nomadnetwork.node']);
    expect(loadDestinationTypeFilter('src-a')).toEqual(['lxmf.delivery']);
    expect(loadDestinationTypeFilter('src-b')).toEqual(['nomadnetwork.node']);
  });

  it('clears the entry for an empty selection', () => {
    saveDestinationTypeFilter('src-a', ['lxmf.delivery']);
    saveDestinationTypeFilter('src-a', []);
    expect(loadDestinationTypeFilter('src-a')).toEqual([]);
  });

  it('ignores a missing source id, malformed JSON and storage errors', () => {
    expect(loadDestinationTypeFilter(undefined)).toEqual([]);
    window.localStorage.setItem('reticulum.destinations.typeFilter.src-a', '{not json');
    expect(loadDestinationTypeFilter('src-a')).toEqual([]);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(loadDestinationTypeFilter('src-a')).toEqual([]);
    expect(() => saveDestinationTypeFilter('src-a', ['x'])).not.toThrow();
  });
});
