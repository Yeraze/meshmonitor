/**
 * A missing grant reads in the Users page's words, never as a raw id
 * ("channel_0:write").
 */
import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import en from '../../../../public/locales/en.json';
import { needsPermission, permissionName } from '../permissionNeeds';

const i18n = i18next.createInstance();
await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false }, keySeparator: false, nsSeparator: false });
const t = i18n.t.bind(i18n);

describe('permission words', () => {
  it.each([
    ['channel_0', 'write', 'Needs write access to Channel 0 (Primary)'],
    ['channel_3', 'write', 'Needs write access to Channel 3'],
    ['nodes', 'read', 'Needs read access to Nodes & map'],
    ['remote_admin', 'write', 'Needs write access to Remote admin'],
    ['settings', 'write', 'Needs write access to Settings'],
  ] as const)('%s:%s reads "%s"', (resource, action, words) => {
    expect(needsPermission(t, resource, action)).toBe(words);
  });

  it('names a permission for the gates card', () => {
    expect(permissionName(t, 'traceroute')).toBe('Write access to Traceroute');
  });

  it('no en.json copy shows a raw permission id', () => {
    const raw = /\b(channel_\d|nodes|messages|settings|security|themes|remote_admin|dashboard|traceroute|configuration):(read|write)\b/;
    const offenders = Object.entries(en as unknown as Record<string, string>).filter(([k, v]) => k.startsWith('workspace.') && raw.test(v));
    expect(offenders).toEqual([]);
  });
});
