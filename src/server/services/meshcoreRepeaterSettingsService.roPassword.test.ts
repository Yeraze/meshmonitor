/**
 * Read-only password (`ro.password`, MeshCore firmware 1.19.0, #6682) in the
 * structured Repeater settings service.
 */
import { describe, it, expect } from 'vitest';
import {
  readRepeaterSettings,
  writeRepeaterSettings,
  type RepeaterCliTransport,
} from './meshcoreRepeaterSettingsService.js';
import { getRepeaterGates } from '../../utils/meshcoreRepeaterSettings.js';

function fakeDevice(roPassword: string | null, over: Record<string, string> = {}, mode: 'local' | 'remote' = 'local') {
  const store: Record<string, string> = {
    lat: '40.5', lon: '-74.25', 'advert.interval': '120', 'flood.advert.interval': '47',
    'flood.max': '64', repeat: 'on', af: '1', rxdelay: '0', txdelay: '0.5', 'direct.txdelay': '0.2',
    'guest.password': 'guest1', 'allow.read.only': 'off',
  };
  if (roPassword !== null) store['ro.password'] = roPassword;
  const sent: string[] = [];
  const t: RepeaterCliTransport = {
    mode,
    async run(cmd) {
      sent.push(cmd);
      if (cmd in over) return over[cmd];
      let m = /^get (\S+)$/.exec(cmd);
      if (m) return m[1] in store ? `  -> > ${store[m[1]]}` : '  -> unknown config: x';
      m = /^set (\S+) ?(.*)$/.exec(cmd);
      if (m) {
        store[m[1]] = m[2];
        return '  -> OK';
      }
      return '  -> Unknown command';
    },
  };
  return { t, sent, store };
}

const gates119 = getRepeaterGates('v1.19.0-abc (Build: 03-Dec-2026)');
const gates118 = getRepeaterGates('v1.18.0');

describe('ro.password gate', () => {
  it('opens at 1.19.0 and stays closed while the version is unknown', () => {
    expect(gates119.roPassword).toBe(true);
    expect(gates118.roPassword).toBe(false);
    expect(getRepeaterGates(null).roPassword).toBe(false);
    expect(getRepeaterGates('garbage').roPassword).toBe(false);
  });

  it('is never read on firmware before 1.19, nor when the version is unknown', async () => {
    for (const g of [gates118, undefined]) {
      const { t, sent } = fakeDevice('ro1');
      const r = await readRepeaterSettings(t, g);
      expect(sent).not.toContain('get ro.password');
      expect(r.roPasswordSet).toBeUndefined();
    }
  });

  it('refuses a write before 1.19 and sends nothing', async () => {
    const { t, sent } = fakeDevice(null);
    const r = await writeRepeaterSettings(t, gates118, {}, { roPassword: 'ro1' });
    expect(r.validationFailed).toBe(true);
    expect(r.results.roPassword?.code).toBe('VALIDATION');
    expect(r.results.roPassword?.error).toMatch(/1\.19\.0/);
    expect(sent).toEqual([]);
  });
});

describe('ro.password on 1.19', () => {
  it('reports only whether one is set, never the value', async () => {
    const { t, sent } = fakeDevice('ro-secret');
    const r = await readRepeaterSettings(t, gates119);
    expect(sent).toContain('get ro.password');
    expect(r.roPasswordSet).toBe(true);
    expect(JSON.stringify(r)).not.toContain('ro-secret');
    expect('roPassword' in r.values).toBe(false);

    const blank = fakeDevice('');
    expect((await readRepeaterSettings(blank.t, gates119)).roPasswordSet).toBe(false);
  });

  it('sets it, verifies the readback, and keeps the value out of the result', async () => {
    const { t, sent, store } = fakeDevice('');
    const current = (await readRepeaterSettings(t, gates119)).values;
    sent.length = 0;
    const r = await writeRepeaterSettings(t, gates119, current, { roPassword: 'ro-new' });
    expect(sent).toContain('set ro.password ro-new');
    expect(store['ro.password']).toBe('ro-new');
    expect(r.ok).toBe(true);
    expect(r.results.roPassword).toMatchObject({ ok: true, changed: true });
    expect(r.read.roPasswordSet).toBe(true);
    expect(JSON.stringify(r)).not.toContain('ro-new');
  });

  it('does not resend an unchanged value (local pre-read)', async () => {
    const { t, sent } = fakeDevice('same');
    const r = await writeRepeaterSettings(t, gates119, {}, { roPassword: 'same' });
    expect(sent.filter((c) => c.startsWith('set '))).toEqual([]);
    expect(r.results.roPassword).toMatchObject({ ok: true, changed: false });
  });

  it('clears it with an empty value', async () => {
    const { t, sent, store } = fakeDevice('old');
    const r = await writeRepeaterSettings(t, gates119, {}, { roPassword: '' });
    expect(sent).toContain('set ro.password ');
    expect(store['ro.password']).toBe('');
    expect(r.results.roPassword?.ok).toBe(true);
    expect(r.read.roPasswordSet).toBe(false);
  });

  it('passes the firmware "must differ" refusal through (it holds no secret)', async () => {
    const { t } = fakeDevice('', {
      'set ro.password guest1': '  -> Error, must differ from admin and guest passwords',
    });
    const r = await writeRepeaterSettings(t, gates119, {}, { roPassword: 'guest1' });
    expect(r.results.roPassword).toMatchObject({
      ok: false,
      code: 'REJECTED',
      error: 'Error, must differ from admin and guest passwords',
    });
  });

  it('remote: a supplied value is always sent, then read back', async () => {
    const { t, sent } = fakeDevice('x', {}, 'remote');
    const r = await writeRepeaterSettings(t, gates119, {}, { roPassword: 'x' }, { deviceType: 'repeater' });
    expect(sent).toEqual(['set ro.password x', 'get ro.password']);
    expect(r.results.roPassword).toMatchObject({ ok: true, changed: true });
  });

  it('is not offered on a Room Server', async () => {
    const { t } = fakeDevice('', {}, 'remote');
    const r = await writeRepeaterSettings(t, gates119, {}, { roPassword: 'x' }, { deviceType: 'room' });
    expect(r.validationFailed).toBe(true);
  });
});
