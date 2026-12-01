import { describe, it, expect } from 'vitest';
import { checkAddContact } from './addContactGuard.js';

const ROUTER = 2;
const complete = {
  nodeNum: 0x1234abcd,
  nodeId: '!1234abcd',
  longName: 'Hilltop Router',
  shortName: 'HTR',
  publicKey: 'AA==',
  hwModel: 9,
  role: ROUTER,
  isLicensed: false,
  isUnmessagable: null,
};

describe('checkAddContact', () => {
  it('passes a complete row through with every user field', () => {
    expect(checkAddContact(complete)).toEqual({
      ok: true,
      contact: { ...complete },
    });
  });

  it('accepts CLIENT (role 0) as a known role', () => {
    const r = checkAddContact({ ...complete, role: 0 });
    expect(r.ok && r.contact.role).toBe(0);
  });

  it('derives nodeId from nodeNum when the row has none', () => {
    const r = checkAddContact({ ...complete, nodeId: null });
    expect(r.ok && r.contact.nodeId).toBe('!1234abcd');
  });

  it('drops row fields that are not part of the contact', () => {
    const r = checkAddContact({ ...complete, keyMismatchDetected: false, lastHeard: 5 } as any);
    expect(r.ok && Object.keys(r.contact)).not.toContain('lastHeard');
    expect(r.ok && Object.keys(r.contact)).not.toContain('keyMismatchDetected');
  });

  it.each([
    ['no-key', { publicKey: null }],
    ['no-key', { publicKey: '' }],
    ['key-mismatch', { keyMismatchDetected: true }],
    ['no-names', { longName: null }],
    ['no-names', { shortName: '' }],
    ['unknown-role', { role: null }],
    ['unknown-role', { role: undefined }],
  ])('refuses with %s for %o', (reason, patch) => {
    expect(checkAddContact({ ...complete, ...patch })).toEqual({ ok: false, reason });
  });
});
