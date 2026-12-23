import { describe, it, expect } from 'vitest';
import { keepSharedKeyText, sharedKeyPeers } from './keySecurityDetails';

const SHARED = 'Key shared with nodes: 123, 456';

describe('keepSharedKeyText (#6922)', () => {
  it('keeps the peer list when another writer clears or sets the details', () => {
    expect(keepSharedKeyText(null, SHARED)).toBe(SHARED);
    expect(keepSharedKeyText('Key mismatch: a... b...', SHARED)).toBe(`Key mismatch: a... b...; ${SHARED}`);
  });

  it('drops the old text around the peer list', () => {
    expect(keepSharedKeyText(null, `Key mismatch: a... b...; ${SHARED}`)).toBe(SHARED);
    expect(keepSharedKeyText(null, `Known low-entropy key; ${SHARED}`)).toBe(SHARED);
  });

  it('never repeats the list, and prefers a newer one', () => {
    expect(keepSharedKeyText('Key shared with nodes: 789', SHARED)).toBe('Key shared with nodes: 789');
  });

  it('passes the text through when no peer list is stored', () => {
    expect(keepSharedKeyText(null, 'Key mismatch: a...')).toBeNull();
    expect(keepSharedKeyText('x', null)).toBe('x');
  });
});

it('sharedKeyPeers reads the peers from combined text', () => {
  expect(sharedKeyPeers(`Known low-entropy key; ${SHARED}`)).toEqual([123, 456]);
  expect(sharedKeyPeers('Key mismatch: node broadcast key ab')).toEqual([]);
  expect(sharedKeyPeers(null)).toEqual([]);
});
