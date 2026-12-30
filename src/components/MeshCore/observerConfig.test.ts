/**
 * Pure unit tests for observerConfig.ts (was DashboardPage.observerConfig.ts) (#4457 Phase 3,
 * extended #5014 Phase 2 WP1). No DOM required — table-driven over spec
 * MESHMAPPER_OBSERVER_PHASE2_SPEC.md §3 (form <-> config mapping, the
 * `brokers[]` migration, `buildObserverConfig` check order) and §3.2
 * (presets) / §3.1 (observerErrorMessageKey mapping, unchanged from Phase 1).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  emptyObserverForm,
  observerFormFromConfig,
  buildObserverConfig,
  observerErrorMessageKey,
  observerBrokerFormFromPreset,
  observerBrokerFormKey,
  emptyObserverBrokerForm,
  OBSERVER_BROKER_PRESETS,
  OBSERVER_REGIONAL_BROKER_PRESETS,
  ALL_OBSERVER_BROKER_PRESETS,
  findObserverBrokerPreset,
  savedObserverPresetId,
  parseSavedObserverPresetId,
  observerBrokerFormFromSaved,
  savedObserverBrokerFromForm,
  MAX_OBSERVER_BROKERS,
  type ObserverForm,
  type ObserverBrokerForm,
} from './observerConfig';

function brokerRow(overrides: Partial<ObserverBrokerForm> = {}): ObserverBrokerForm {
  return {
    id: 'row-1',
    url: 'wss://mqtt-us-v1.letsmesh.net:443',
    authMode: 'token',
    tokenAudience: 'meshcore-mqtt',
    label: '',
    verifyTls: true,
    ...overrides,
  };
}

function form(overrides: Partial<ObserverForm> = {}): ObserverForm {
  return {
    enabled: true,
    iataCode: 'MCO',
    brokers: [brokerRow()],
    ...overrides,
  };
}

/** Convenience: a form with a single row, some of whose fields are overridden. */
function formWithRow(
  rowOverrides: Partial<ObserverBrokerForm> = {},
  formOverrides: Partial<Omit<ObserverForm, 'brokers'>> = {},
): ObserverForm {
  return form({ brokers: [brokerRow(rowOverrides)], ...formOverrides });
}

/** Strip the client-only `id` field for equality assertions against fixed shapes. */
function withoutIds(f: ObserverForm) {
  return { ...f, brokers: f.brokers.map(({ id: _id, ...rest }) => rest) };
}

function nineRows(): ObserverBrokerForm[] {
  return Array.from({ length: 9 }, (_, i) =>
    brokerRow({ id: `r${i}`, url: `wss://host${i}.example:443`, tokenAudience: `aud${i}` }),
  );
}

describe('emptyObserverForm', () => {
  it('returns all-empty disabled form', () => {
    expect(emptyObserverForm()).toEqual({ enabled: false, iataCode: '', brokers: [], ownerPublicKey: '', ownerEmail: '' });
  });
});

describe('buildObserverConfig — disabled (preserves operator work)', () => {
  it('returns a disabled block preserving brokers/iataCode, with no validation of row content', () => {
    const result = buildObserverConfig(
      form({ enabled: false, iataCode: 'garbage', brokers: [brokerRow({ url: '', tokenAudience: 'a b' })] }),
    );
    expect(result.error).toBeUndefined();
    expect(result.config).toEqual({
      enabled: false,
      authMode: 'token',
      iataCode: 'GARBAGE',
      brokers: [{ url: '', authMode: 'token', tokenAudience: 'a b' }],
    });
  });

  it('disabled form preserves multiple brokers and iataCode, sets enabled:false', () => {
    const result = buildObserverConfig(
      form({
        enabled: false,
        iataCode: 'mco',
        brokers: [brokerRow({ id: 'r1' }), brokerRow({ id: 'r2', url: 'wss://b.example:443', tokenAudience: 'aud-b' })],
      }),
    );
    expect(result.error).toBeUndefined();
    expect(result.config?.enabled).toBe(false);
    expect(result.config?.iataCode).toBe('MCO');
    expect(result.config?.brokers).toHaveLength(2);
  });

  it('disabled form with 9 rows still returns observer_error_too_many_brokers', () => {
    const result = buildObserverConfig(form({ enabled: false, brokers: nineRows() }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_too_many_brokers');
    expect(result.error?.params).toEqual({ max: MAX_OBSERVER_BROKERS });
  });
});

describe('buildObserverConfig — no brokers (check: rows.length === 0)', () => {
  it('zero rows fails with observer_error_no_brokers', () => {
    const result = buildObserverConfig(form({ brokers: [] }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_no_brokers');
  });
});

describe('buildObserverConfig — too many brokers (check: rows.length > MAX)', () => {
  it('9 rows fails with observer_error_too_many_brokers and params.max === 8', () => {
    const result = buildObserverConfig(form({ brokers: nineRows() }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_too_many_brokers');
    expect(result.error?.params).toEqual({ max: 8 });
    expect(MAX_OBSERVER_BROKERS).toBe(8);
  });
});

describe('buildObserverConfig — broker URL required (per row)', () => {
  it('empty broker URL fails on row 1', () => {
    const result = buildObserverConfig(formWithRow({ url: '' }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_broker_required');
    expect(result.error?.params).toEqual({ index: 1 });
  });

  it('whitespace-only broker URL fails', () => {
    const result = buildObserverConfig(formWithRow({ url: '   ' }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_broker_required');
  });

  it('reports a later row with 1-based index', () => {
    const result = buildObserverConfig(
      form({ brokers: [brokerRow({ id: 'r1' }), brokerRow({ id: 'r2', url: '' })] }),
    );
    expect(result.error?.key).toBe('meshcore.form.observer_error_broker_required');
    expect(result.error?.params).toEqual({ index: 2 });
  });

  it('a row with only a label is kept (not sanitised away) and fails the URL-required check', () => {
    const result = buildObserverConfig(formWithRow({ url: '', tokenAudience: '', label: 'Only a label' }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_broker_required');
  });
});

describe('buildObserverConfig — broker URL scheme (per row)', () => {
  it.each(['wss://host:443', 'ws://h', 'mqtt://h', 'mqtts://h', 'mqtt-us-v1.letsmesh.net:443'])(
    'accepts %s',
    (url) => {
      const result = buildObserverConfig(formWithRow({ url }));
      expect(result.error).toBeUndefined();
      expect(result.config).toBeDefined();
    },
  );

  it.each(['http://h', 'https://h', 'tcp://h', 'tls://h'])('rejects %s', (url) => {
    const result = buildObserverConfig(formWithRow({ url }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_broker_scheme');
    expect(result.error?.params).toEqual({ index: 1 });
  });
});

describe('buildObserverConfig — broker URL host parseability (per row)', () => {
  it('rejects a scheme with no host', () => {
    const result = buildObserverConfig(formWithRow({ url: 'wss://' }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_broker_invalid');
  });
});

describe('buildObserverConfig — token audience (per row, token mode only)', () => {
  it.each(['', '  ', 'a b', 'a\tb', 'x'.repeat(256)])('rejects %j', (audience) => {
    const result = buildObserverConfig(formWithRow({ tokenAudience: audience }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_broker_audience');
  });

  it('accepts exactly 255 chars', () => {
    const result = buildObserverConfig(formWithRow({ tokenAudience: 'x'.repeat(255) }));
    expect(result.error).toBeUndefined();
    expect(result.config?.brokers[0].tokenAudience).toBe('x'.repeat(255));
  });

  it('is skipped entirely in password mode', () => {
    expect(buildObserverConfig(formWithRow({ authMode: 'password', tokenAudience: '' })).error).toBeUndefined();
    expect(buildObserverConfig(formWithRow({ authMode: 'password', tokenAudience: 'a b' })).error).toBeUndefined();
  });
});

describe('buildObserverConfig — label length (per row)', () => {
  it('65-char label fails', () => {
    const result = buildObserverConfig(formWithRow({ label: 'x'.repeat(65) }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_broker_label');
  });

  it('64-char label passes', () => {
    const result = buildObserverConfig(formWithRow({ label: 'x'.repeat(64) }));
    expect(result.error).toBeUndefined();
  });
});

describe('buildObserverConfig — duplicate broker URLs', () => {
  it('duplicate rows differing only in case/trailing whitespace fail at index 2', () => {
    const result = buildObserverConfig(
      form({
        brokers: [
          brokerRow({ id: 'r1', url: 'wss://HOST.example:443' }),
          brokerRow({ id: 'r2', url: '  wss://host.example:443  ' }),
        ],
      }),
    );
    expect(result.error?.key).toBe('meshcore.form.observer_error_duplicate_broker');
    expect(result.error?.params).toEqual({ index: 2 });
  });

  it('a bare host:8883 row and an explicit mqtts://host:8883 row collide', () => {
    const result = buildObserverConfig(
      form({
        brokers: [
          brokerRow({ id: 'r1', url: 'host.example:8883' }),
          brokerRow({ id: 'r2', url: 'mqtts://host.example:8883' }),
        ],
      }),
    );
    expect(result.error?.key).toBe('meshcore.form.observer_error_duplicate_broker');
    expect(result.error?.params).toEqual({ index: 2 });
  });

  it('distinct URLs do not collide', () => {
    const result = buildObserverConfig(
      form({
        brokers: [
          brokerRow({ id: 'r1', url: 'wss://a.example:443' }),
          brokerRow({ id: 'r2', url: 'wss://b.example:443' }),
        ],
      }),
    );
    expect(result.error).toBeUndefined();
  });
});

describe('buildObserverConfig — IATA code (block-level, checked last)', () => {
  it.each(['MCO', 'mco', 'test', 'TEST'])('accepts %s', (code) => {
    const result = buildObserverConfig(form({ iataCode: code }));
    expect(result.error).toBeUndefined();
  });

  it.each(['MC', 'MCOX', '12', ''])('rejects %s', (code) => {
    const result = buildObserverConfig(form({ iataCode: code }));
    expect(result.error?.key).toBe('meshcore.form.observer_error_iata');
  });
});

describe('buildObserverConfig — row sanitisation', () => {
  it('drops a fully-abandoned blank row', () => {
    const result = buildObserverConfig(
      form({ brokers: [brokerRow(), brokerRow({ id: 'blank', url: '', label: '', tokenAudience: '' })] }),
    );
    expect(result.error).toBeUndefined();
    expect(result.config?.brokers).toHaveLength(1);
  });
});

describe('buildObserverConfig — output shape', () => {
  it('has no brokerUrl key and no top-level tokenAudience key', () => {
    const result = buildObserverConfig(form());
    expect(Object.keys(result.config as object)).toEqual(['enabled', 'authMode', 'iataCode', 'brokers']);
  });

  it('trims url/tokenAudience/label and uppercases iataCode', () => {
    const result = buildObserverConfig(
      form({
        iataCode: 'mco',
        brokers: [
          brokerRow({
            url: '  wss://mqtt-us-v1.letsmesh.net:443  ',
            tokenAudience: '  meshcore-mqtt  ',
            label: '  MeshMapper  ',
          }),
        ],
      }),
    );
    expect(result.error).toBeUndefined();
    expect(result.config).toEqual({
      enabled: true,
      authMode: 'token',
      iataCode: 'MCO',
      brokers: [
        {
          url: 'wss://mqtt-us-v1.letsmesh.net:443',
          authMode: 'token',
          tokenAudience: 'meshcore-mqtt',
          label: 'MeshMapper',
        },
      ],
    });
  });

  it("uppercases 'test' to 'TEST'", () => {
    const result = buildObserverConfig(form({ iataCode: 'test' }));
    expect(result.config?.iataCode).toBe('TEST');
  });

  it('accepts a bare host:port and leaves it un-normalized (server normalizes)', () => {
    const result = buildObserverConfig(formWithRow({ url: 'mqtt-us-v1.letsmesh.net:443' }));
    expect(result.error).toBeUndefined();
    expect(result.config?.brokers[0].url).toBe('mqtt-us-v1.letsmesh.net:443');
  });

  it('omits label when blank', () => {
    const result = buildObserverConfig(formWithRow({ label: '   ' }));
    expect(result.error).toBeUndefined();
    expect(result.config?.brokers[0]).not.toHaveProperty('label');
  });

  it('block-level authMode mirrors brokers[0].authMode (password-then-token)', () => {
    const result = buildObserverConfig(
      form({
        brokers: [
          brokerRow({ id: 'r1', authMode: 'password', url: 'wss://a.example:443' }),
          brokerRow({ id: 'r2', authMode: 'token', url: 'wss://b.example:443', tokenAudience: 'aud-b' }),
        ],
      }),
    );
    expect(result.error).toBeUndefined();
    expect(result.config?.authMode).toBe('password');
  });

  it('block-level authMode mirrors brokers[0].authMode (token-then-password)', () => {
    const result = buildObserverConfig(
      form({
        brokers: [
          brokerRow({ id: 'r1', authMode: 'token', url: 'wss://a.example:443', tokenAudience: 'aud-a' }),
          brokerRow({ id: 'r2', authMode: 'password', url: 'wss://b.example:443' }),
        ],
      }),
    );
    expect(result.error).toBeUndefined();
    expect(result.config?.authMode).toBe('token');
  });
});

describe('buildObserverConfig — password auth mode (#4595), per row', () => {
  it('builds without a tokenAudience and drops any stale one', () => {
    const result = buildObserverConfig(formWithRow({ authMode: 'password', tokenAudience: 'stale-audience' }));
    expect(result.error).toBeUndefined();
    expect(result.config?.brokers[0]).toEqual({
      url: 'wss://mqtt-us-v1.letsmesh.net:443',
      authMode: 'password',
    });
  });

  it('still validates the row URL and the block-level IATA code', () => {
    expect(buildObserverConfig(formWithRow({ authMode: 'password', url: '' })).error?.key).toBe(
      'meshcore.form.observer_error_broker_required',
    );
    expect(
      buildObserverConfig(form({ iataCode: 'garbage', brokers: [brokerRow({ authMode: 'password' })] })).error?.key,
    ).toBe('meshcore.form.observer_error_iata');
  });

  it('token mode still requires an audience', () => {
    expect(buildObserverConfig(formWithRow({ authMode: 'token', tokenAudience: '' })).error?.key).toBe(
      'meshcore.form.observer_error_broker_audience',
    );
  });
});

describe('observerFormFromConfig', () => {
  it.each([undefined, null, 42, 'x', []])('returns emptyObserverForm() for %j', (input) => {
    expect(observerFormFromConfig(input)).toEqual(emptyObserverForm());
  });

  it('returns emptyObserverForm() for an empty object', () => {
    expect(observerFormFromConfig({})).toEqual(emptyObserverForm());
  });

  it('legacy { brokerUrl, authMode: token, tokenAudience } -> exactly one row carrying that URL, mode and audience', () => {
    const cfg = {
      enabled: true,
      authMode: 'token',
      brokerUrl: 'wss://legacy.example:443',
      iataCode: 'MCO',
      tokenAudience: 'legacy-aud',
    };
    const result = observerFormFromConfig(cfg);
    expect(withoutIds(result)).toEqual({
      enabled: true,
      iataCode: 'MCO',
      ownerPublicKey: '',
      ownerEmail: '',
      brokers: [{ url: 'wss://legacy.example:443', authMode: 'token', tokenAudience: 'legacy-aud', tokenTtlSeconds: '', label: '', verifyTls: true, ownerPublicKey: '', ownerEmail: '' }],
    });
  });

  it("legacy { brokerUrl, authMode: password } -> one password-mode row, audience ''", () => {
    const cfg = { enabled: true, authMode: 'password', brokerUrl: 'wss://legacy.example:443' };
    const result = observerFormFromConfig(cfg);
    expect(withoutIds(result)).toEqual({
      enabled: true,
      iataCode: '',
      ownerPublicKey: '',
      ownerEmail: '',
      brokers: [{ url: 'wss://legacy.example:443', authMode: 'password', tokenAudience: '', tokenTtlSeconds: '', label: '', verifyTls: true, ownerPublicKey: '', ownerEmail: '' }],
    });
  });

  it('brokers[] present -> brokerUrl on the same block is ignored (not unioned)', () => {
    const cfg = {
      enabled: true,
      brokerUrl: 'wss://legacy.example:443',
      brokers: [{ url: 'wss://real.example:443', authMode: 'token', tokenAudience: 'aud' }],
    };
    const result = observerFormFromConfig(cfg);
    expect(result.brokers).toHaveLength(1);
    expect(result.brokers[0].url).toBe('wss://real.example:443');
  });

  it('a brokers[] entry with no authMode inherits the block-level authMode', () => {
    const cfg = { enabled: true, authMode: 'password', brokers: [{ url: 'wss://h.example:443' }] };
    const result = observerFormFromConfig(cfg);
    expect(result.brokers[0].authMode).toBe('password');
  });

  it("a brokers[] entry with no tokenAudience gets '', NOT the block-level tokenAudience", () => {
    const cfg = {
      enabled: true,
      tokenAudience: 'block-level-aud',
      brokers: [{ url: 'wss://h.example:443', authMode: 'token' }],
    };
    const result = observerFormFromConfig(cfg);
    expect(result.brokers[0].tokenAudience).toBe('');
  });

  it('brokers: [] and no brokerUrl -> zero rows', () => {
    const result = observerFormFromConfig({ enabled: true, brokers: [] });
    expect(result.brokers).toEqual([]);
  });

  it('a non-object entry inside brokers yields an all-blank row, no throw', () => {
    const result = observerFormFromConfig({ enabled: true, brokers: [null, 'x', 42, []] });
    expect(result.brokers).toHaveLength(4);
    for (const row of result.brokers) {
      expect(row.url).toBe('');
      expect(row.authMode).toBe('token');
      expect(row.tokenAudience).toBe('');
      expect(row.label).toBe('');
    }
  });

  it('round-trips a full multi-broker block', () => {
    const cfg = {
      enabled: true,
      authMode: 'token',
      iataCode: 'MCO',
      brokers: [
        { url: 'wss://a.example:443', authMode: 'token', tokenAudience: 'aud-a', label: 'A' },
        { url: 'wss://b.example:443', authMode: 'password' },
      ],
    };
    const result = observerFormFromConfig(cfg);
    expect(withoutIds(result)).toEqual({
      enabled: true,
      iataCode: 'MCO',
      ownerPublicKey: '',
      ownerEmail: '',
      brokers: [
        { url: 'wss://a.example:443', authMode: 'token', tokenAudience: 'aud-a', tokenTtlSeconds: '', label: 'A', verifyTls: true, ownerPublicKey: '', ownerEmail: '' },
        { url: 'wss://b.example:443', authMode: 'password', tokenAudience: '', tokenTtlSeconds: '', label: '', verifyTls: true, ownerPublicKey: '', ownerEmail: '' },
      ],
    });
  });

  // ── legacy authMode seeding (#4595), now per synthesized row ──────────────
  it('seeds a token-mode legacy row when the stored block predates #4595', () => {
    const result = observerFormFromConfig({ enabled: true, brokerUrl: 'wss://h.example' });
    expect(result.brokers[0].authMode).toBe('token');
  });

  it('seeds a password-mode legacy row from a stored password-mode block', () => {
    const result = observerFormFromConfig({ enabled: true, authMode: 'password', brokerUrl: 'wss://h.example' });
    expect(result.brokers[0].authMode).toBe('password');
  });

  it('falls back to token for an unrecognized stored authMode', () => {
    const result = observerFormFromConfig({ enabled: true, authMode: 'oauth', brokerUrl: 'wss://h.example' });
    expect(result.brokers[0].authMode).toBe('token');
  });
});

describe('OBSERVER_BROKER_PRESETS', () => {
  it('has all seven presets, in order, with custom last', () => {
    expect(OBSERVER_BROKER_PRESETS.map((p) => p.id)).toEqual([
      'meshmapper',
      'letsmesh_us',
      'letsmesh_eu',
      'meshcore_ca_primary',
      'meshcore_ca_backup',
      'rflab',
      'custom',
    ]);
  });

  // #5672 — values from https://rflab.io/guides/observer-firmware.html.
  it('the RF Lab preset carries its broker exactly', () => {
    expect(OBSERVER_BROKER_PRESETS.find((p) => p.id === 'rflab')).toEqual({
      id: 'rflab',
      labelKey: 'meshcore.form.observer_preset_rflab',
      labelFallback: 'RF Lab',
      url: 'wss://mqtt.rflab.io:443',
      tokenAudience: 'mqtt.rflab.io',
      label: 'RF Lab',
    });
  });

  // #5671 — values from https://meshcore.ca/analyzer/broker-reference/.
  it('the meshcore.ca presets carry the primary and backup broker exactly', () => {
    const primary = OBSERVER_BROKER_PRESETS.find((p) => p.id === 'meshcore_ca_primary');
    const backup = OBSERVER_BROKER_PRESETS.find((p) => p.id === 'meshcore_ca_backup');
    expect(primary).toEqual({
      id: 'meshcore_ca_primary',
      labelKey: 'meshcore.form.observer_preset_meshcore_ca_primary',
      labelFallback: 'meshcore.ca Primary',
      url: 'wss://mqtt1.meshcore.ca:443',
      tokenAudience: 'mqtt1.meshcore.ca',
      label: 'meshcore.ca Primary',
    });
    expect(backup).toEqual({
      id: 'meshcore_ca_backup',
      labelKey: 'meshcore.form.observer_preset_meshcore_ca_backup',
      labelFallback: 'meshcore.ca Backup',
      url: 'wss://mqtt2.meshcore.ca:443',
      tokenAudience: 'mqtt2.meshcore.ca',
      label: 'meshcore.ca Backup',
    });
  });

  // Table-wide invariants, so the next preset is checked without a new test.
  const named = OBSERVER_BROKER_PRESETS.filter((p) => p.id !== 'custom');

  it.each(named.map((p) => [p.id, p] as const))('%s is WSS on 443 with the broker host as audience', (_id, preset) => {
    const parsed = new URL(preset.url);
    expect(parsed.protocol).toBe('wss:');
    // WHATWG URL drops the default port for wss, so check the literal too.
    expect(preset.url.endsWith(':443')).toBe(true);
    expect(parsed.pathname).toBe('/');
    expect(preset.tokenAudience).toBe(parsed.hostname);
    expect(preset.label).toBe(preset.labelFallback);
    expect(preset.label.length).toBeLessThanOrEqual(64);
  });

  it('every preset label is in en.json and matches its fallback', () => {
    const en = JSON.parse(readFileSync(resolve(process.cwd(), 'public/locales/en.json'), 'utf8')) as Record<string, string>;
    for (const preset of OBSERVER_BROKER_PRESETS) {
      expect(en[preset.labelKey], preset.labelKey).toBe(preset.labelFallback);
    }
  });

  it('ids, URLs (by broker key) and label keys are unique', () => {
    const unique = (values: string[]) => new Set(values).size === values.length;
    expect(unique(OBSERVER_BROKER_PRESETS.map((p) => p.id))).toBe(true);
    expect(unique(OBSERVER_BROKER_PRESETS.map((p) => p.labelKey))).toBe(true);
    expect(unique(named.map((p) => observerBrokerFormKey(p.url)))).toBe(true);
  });

  it.each(named.map((p) => [p.id, p] as const))(
    '%s builds the same config a hand-typed row with its values would',
    (_id, preset) => {
      const fromPreset = buildObserverConfig({
        enabled: true,
        iataCode: 'YYZ',
        brokers: [observerBrokerFormFromPreset(preset)],
      });
      const typed = buildObserverConfig({
        enabled: true,
        iataCode: 'YYZ',
        brokers: [
          { ...emptyObserverBrokerForm(), url: preset.url, tokenAudience: preset.tokenAudience, label: preset.label },
        ],
      });
      expect(fromPreset.error).toBeUndefined();
      expect(fromPreset.config).toEqual(typed.config);
      expect(fromPreset.config?.brokers).toEqual([
        { url: preset.url, authMode: 'token', tokenAudience: preset.tokenAudience, label: preset.label },
      ]);
    },
  );

  it.each(named.map((p) => [p.id, p] as const))('%s twice is a duplicate-broker error on the second row', (_id, preset) => {
    const result = buildObserverConfig({
      enabled: true,
      iataCode: 'YYZ',
      brokers: [observerBrokerFormFromPreset(preset), observerBrokerFormFromPreset(preset)],
    });
    expect(result.error?.key).toBe('meshcore.form.observer_error_duplicate_broker');
    expect(result.error?.params).toEqual({ index: 2 });
  });

  it('every named preset together is one valid block under the broker cap', () => {
    expect(named.length).toBeLessThanOrEqual(MAX_OBSERVER_BROKERS);
    const result = buildObserverConfig({
      enabled: true,
      iataCode: 'YYZ',
      brokers: named.map(observerBrokerFormFromPreset),
    });
    expect(result.error).toBeUndefined();
    expect(result.config?.brokers.map((b) => b.url)).toEqual(named.map((p) => p.url));
  });

  it('meshcore.ca Primary plus Backup are two distinct brokers', () => {
    const rows = OBSERVER_BROKER_PRESETS.filter((p) => p.id.startsWith('meshcore_ca_')).map(observerBrokerFormFromPreset);
    const result = buildObserverConfig({ enabled: true, iataCode: 'YYZ', brokers: rows });
    expect(result.error).toBeUndefined();
    expect(result.config?.brokers.map((b) => b.url)).toEqual(['wss://mqtt1.meshcore.ca:443', 'wss://mqtt2.meshcore.ca:443']);
  });

  it('the original three presets are token mode with host-as-audience', () => {
    const [meshmapper, us, eu] = OBSERVER_BROKER_PRESETS;
    expect(meshmapper.url).toBe('wss://mqtt.meshmapper.net:443');
    expect(meshmapper.tokenAudience).toBe('mqtt.meshmapper.net');
    expect(meshmapper.label).toBe('MeshMapper');

    expect(us.url).toBe('wss://mqtt-us-v1.letsmesh.net:443');
    expect(us.tokenAudience).toBe('mqtt-us-v1.letsmesh.net');
    expect(us.label).toBe('LetsMesh US');

    expect(eu.url).toBe('wss://mqtt-eu-v1.letsmesh.net:443');
    expect(eu.tokenAudience).toBe('mqtt-eu-v1.letsmesh.net');
    expect(eu.label).toBe('LetsMesh EU');
  });

  it('custom is blank', () => {
    const custom = OBSERVER_BROKER_PRESETS.find((p) => p.id === 'custom')!;
    expect(custom.url).toBe('');
    expect(custom.tokenAudience).toBe('');
    expect(custom.label).toBe('');
  });
});

describe('observerBrokerFormFromPreset', () => {
  it('produces unique ids across calls', () => {
    const a = observerBrokerFormFromPreset(OBSERVER_BROKER_PRESETS[0]);
    const b = observerBrokerFormFromPreset(OBSERVER_BROKER_PRESETS[0]);
    expect(a.id).not.toBe(b.id);
  });

  it('produces a token-mode row carrying the preset URL/audience/label', () => {
    const row = observerBrokerFormFromPreset(OBSERVER_BROKER_PRESETS[0]);
    expect(row.authMode).toBe('token');
    expect(row.url).toBe('wss://mqtt.meshmapper.net:443');
    expect(row.tokenAudience).toBe('mqtt.meshmapper.net');
    expect(row.label).toBe('MeshMapper');
  });
});

describe('an 8-broker block built from presets fits the server byte cap', () => {
  it('serializes under MAX_OBSERVER_CONFIG_BYTES (1536)', () => {
    const named = OBSERVER_BROKER_PRESETS.filter((p) => p.id !== 'custom');
    const rows = Array.from({ length: 8 }, (_, i) => {
      const row = observerBrokerFormFromPreset(named[i % named.length]);
      // Presets alone are only 3 distinct hosts; make each row unique so this
      // exercises 8 REAL brokers rather than tripping the duplicate check.
      return { ...row, url: row.url.replace('://', `://n${i}.`) };
    });
    const result = buildObserverConfig(form({ brokers: rows }));
    expect(result.error).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(result.config), 'utf8')).toBeLessThan(1536);
  });
});

describe('observerErrorMessageKey', () => {
  it.each([
    ['INVALID_BROKER_URL', 'meshcore.form.observer_error_broker_invalid'],
    ['INVALID_IATA_CODE', 'meshcore.form.observer_error_iata'],
    ['OBSERVER_REQUIRES_COMPANION', 'meshcore.form.observer_error_requires_companion'],
    ['OBSERVER_KEY_IN_CONFIG', 'meshcore.form.observer_error_key_in_config'],
  ])('maps %s -> %s', (code, key) => {
    expect(observerErrorMessageKey(code)).toBe(key);
  });

  it.each([undefined, null, 'INVALID_PARAMETER', 'NOPE'])('returns null for %j', (code) => {
    expect(observerErrorMessageKey(code)).toBeNull();
  });
});

describe('verifyTls (#6250)', () => {
  it('defaults to verify on new and preset rows', () => {
    expect(emptyObserverBrokerForm().verifyTls).toBe(true);
    expect(observerBrokerFormFromPreset(OBSERVER_BROKER_PRESETS[0]).verifyTls).toBe(true);
  });

  it('loads rejectUnauthorized: false as verifyTls off, anything else as on', () => {
    const f = observerFormFromConfig({
      enabled: true,
      iataCode: 'MCO',
      brokers: [
        { url: 'mqtts://a.test:8883', authMode: 'password', rejectUnauthorized: false },
        { url: 'mqtts://b.test:8883', authMode: 'password', rejectUnauthorized: true },
        { url: 'mqtts://c.test:8883', authMode: 'password' },
      ],
    });
    expect(f.brokers.map((b) => b.verifyTls)).toEqual([false, true, true]);
  });

  it('writes rejectUnauthorized: false only for a row with checks off', () => {
    const result = buildObserverConfig(
      form({
        brokers: [
          brokerRow({ id: 'a', url: 'mqtts://a.test:8883', verifyTls: false }),
          brokerRow({ id: 'b', url: 'mqtts://b.test:8883' }),
        ],
      }),
    );
    expect(result.config?.brokers[0].rejectUnauthorized).toBe(false);
    expect('rejectUnauthorized' in result.config!.brokers[1]).toBe(false);
  });
});

describe('tokenTtlSeconds (per-broker token lifetime)', () => {
  it('round-trips a stored 3600 through the form as "3600" and back to the wire as 3600', () => {
    const f = observerFormFromConfig({
      enabled: true,
      iataCode: 'MCO',
      brokers: [{ url: 'wss://a.test:443', authMode: 'token', tokenAudience: 'aud', tokenTtlSeconds: 3600 }],
    });
    expect(f.brokers[0].tokenTtlSeconds).toBe('3600');
    const built = buildObserverConfig({ ...f, brokers: f.brokers });
    expect(built.error).toBeUndefined();
    expect(built.config?.brokers[0].tokenTtlSeconds).toBe(3600);
  });

  it('a stored entry without the key seeds an empty form value and stays omitted on the wire', () => {
    const f = observerFormFromConfig({
      enabled: true,
      iataCode: 'MCO',
      brokers: [{ url: 'wss://a.test:443', authMode: 'token', tokenAudience: 'aud' }],
    });
    expect(f.brokers[0].tokenTtlSeconds).toBe('');
    const built = buildObserverConfig(f);
    expect(built.error).toBeUndefined();
    expect('tokenTtlSeconds' in built.config!.brokers[0]).toBe(false);
  });

  it('a blank tokenTtlSeconds omits the key on the wire', () => {
    const result = buildObserverConfig(form({ brokers: [brokerRow({ tokenTtlSeconds: '' })] }));
    expect(result.error).toBeUndefined();
    expect('tokenTtlSeconds' in result.config!.brokers[0]).toBe(false);

    const whitespace = buildObserverConfig(form({ brokers: [brokerRow({ tokenTtlSeconds: '   ' })] }));
    expect('tokenTtlSeconds' in whitespace.config!.brokers[0]).toBe(false);
  });

  it('a password row drops tokenTtlSeconds even when the form value is set', () => {
    const result = buildObserverConfig(
      form({ brokers: [brokerRow({ authMode: 'password', tokenTtlSeconds: '3600' })] }),
    );
    expect(result.error).toBeUndefined();
    expect('tokenTtlSeconds' in result.config!.brokers[0]).toBe(false);
  });
});

describe('owner claims (#6454)', () => {
  const KEY = 'ab'.repeat(32);
  const tokenRow = (extra: Partial<ObserverBrokerForm> = {}): ObserverBrokerForm => ({
    id: 'r1',
    url: 'wss://a.example:443',
    authMode: 'token',
    tokenAudience: 'aud',
    label: '',
    verifyTls: true,
    ownerPublicKey: '',
    ownerEmail: '',
    ...extra,
  });
  const form = (extra: Partial<ObserverForm> = {}): ObserverForm => ({
    enabled: true,
    iataCode: 'MCO',
    brokers: [tokenRow()],
    ownerPublicKey: '',
    ownerEmail: '',
    ...extra,
  });

  it('reads the block default and per-broker overrides from config', () => {
    const result = observerFormFromConfig({
      enabled: true,
      ownerPublicKey: KEY,
      ownerEmail: 'me@example.com',
      brokers: [{ url: 'wss://a.example:443', tokenAudience: 'aud', ownerEmail: 'alias@example.com' }],
    });
    expect(result.ownerPublicKey).toBe(KEY);
    expect(result.ownerEmail).toBe('me@example.com');
    expect(result.brokers[0].ownerEmail).toBe('alias@example.com');
    expect(result.brokers[0].ownerPublicKey).toBe('');
  });

  it('writes trimmed values, and omits blanks', () => {
    const built = buildObserverConfig(
      form({ ownerPublicKey: ` ${KEY} `, brokers: [tokenRow({ ownerEmail: ' alias@example.com ' })] }),
    );
    expect(built.config!.ownerPublicKey).toBe(KEY);
    expect(built.config).not.toHaveProperty('ownerEmail');
    expect(built.config!.brokers[0].ownerEmail).toBe('alias@example.com');
    expect(built.config!.brokers[0]).not.toHaveProperty('ownerPublicKey');
  });

  it('a password-mode row drops its overrides', () => {
    const built = buildObserverConfig(
      form({ brokers: [tokenRow({ authMode: 'password', ownerPublicKey: 'junk', ownerEmail: 'junk' })] }),
    );
    expect(built.error).toBeUndefined();
    expect(built.config!.brokers[0]).not.toHaveProperty('ownerPublicKey');
    expect(built.config!.brokers[0]).not.toHaveProperty('ownerEmail');
  });

  it('rejects an invalid default, even with the observer disabled', () => {
    expect(buildObserverConfig(form({ enabled: false, ownerPublicKey: 'abc' })).error?.key).toBe(
      'meshcore.observer.owner_key_invalid',
    );
    expect(buildObserverConfig(form({ ownerEmail: 'nope' })).error?.key).toBe('meshcore.observer.owner_email_invalid');
  });

  it('rejects an invalid per-broker override with the broker index', () => {
    const built = buildObserverConfig(form({ brokers: [tokenRow({ ownerPublicKey: 'zz'.repeat(32) })] }));
    expect(built.error).toEqual({
      key: 'meshcore.observer.broker_owner_key_invalid',
      fallback: 'Broker {{index}}: owner public key must be 64 hex characters',
      params: { index: 1 },
    });
  });
});

describe('buildObserverConfig — a token lifetime is not a blank row', () => {
  it('buildObserverConfig keeps a URL-less row that only has a token lifetime, so it fails validation instead of vanishing', () => {
    const result = buildObserverConfig(
      form({
        brokers: [
          brokerRow({ url: '', label: '', tokenAudience: '', ownerPublicKey: '', ownerEmail: '', tokenTtlSeconds: '3600' }),
        ],
      }),
    );
    expect(result.error).toEqual({
      key: 'meshcore.form.observer_error_broker_required',
      fallback: 'Broker {{index}}: broker URL is required',
      params: { index: 1 },
    });
    expect(result.config).toBeUndefined();
  });
});

describe('OBSERVER_REGIONAL_BROKER_PRESETS', () => {
  it('lists 25 regional analyzers, none a featured broker', () => {
    expect(OBSERVER_REGIONAL_BROKER_PRESETS).toHaveLength(25);
    const featuredKeys = new Set(
      OBSERVER_BROKER_PRESETS.filter((p) => p.id !== 'custom').map((p) => observerBrokerFormKey(p.url)),
    );
    for (const preset of OBSERVER_REGIONAL_BROKER_PRESETS) {
      expect(featuredKeys.has(observerBrokerFormKey(preset.url)), preset.id).toBe(false);
    }
  });

  it.each(OBSERVER_REGIONAL_BROKER_PRESETS.map((p) => [p.id, p] as const))(
    '%s is WSS on 443 with the broker host as audience, and builds a valid row',
    (_id, preset) => {
      const parsed = new URL(preset.url);
      expect(parsed.protocol).toBe('wss:');
      expect(preset.url).toMatch(/:443(\/mqtt)?$/);
      expect(preset.tokenAudience).toBe(parsed.hostname);
      expect(preset.label).toBe(preset.labelFallback);
      const result = buildObserverConfig({ enabled: true, iataCode: 'MIA', brokers: [observerBrokerFormFromPreset(preset)] });
      expect(result.error).toBeUndefined();
    },
  );

  it('keeps the WebSocket path the reference client sets', () => {
    const withPath = OBSERVER_REGIONAL_BROKER_PRESETS.filter((p) => p.url.endsWith('/mqtt')).map((p) => p.id);
    expect(withPath).toEqual(['corecomms', 'idahomesh', 'meshomatic', 'meshtexas', 'upstatemesh']);
  });

  it('ids, label keys and broker URLs are unique across every built-in preset', () => {
    const unique = (values: string[]) => new Set(values).size === values.length;
    expect(unique(ALL_OBSERVER_BROKER_PRESETS.map((p) => p.id))).toBe(true);
    expect(unique(ALL_OBSERVER_BROKER_PRESETS.map((p) => p.labelKey))).toBe(true);
    expect(
      unique(ALL_OBSERVER_BROKER_PRESETS.filter((p) => p.url).map((p) => observerBrokerFormKey(p.url))),
    ).toBe(true);
  });

  it('every regional label is in en.json and matches its fallback', () => {
    const en = JSON.parse(readFileSync(resolve(process.cwd(), 'public/locales/en.json'), 'utf8')) as Record<string, string>;
    for (const preset of OBSERVER_REGIONAL_BROKER_PRESETS) {
      expect(en[preset.labelKey], preset.labelKey).toBe(preset.labelFallback);
    }
  });

  it('findObserverBrokerPreset finds featured and regional presets', () => {
    expect(findObserverBrokerPreset('meshmapper')?.label).toBe('MeshMapper');
    expect(findObserverBrokerPreset('flmesh_us')?.url).toBe('wss://mcmqtt.jntconnections.com:443');
    expect(findObserverBrokerPreset('meshomatic')?.tokenAudience).toBe('us-east.meshomatic.net');
    expect(findObserverBrokerPreset('nope')).toBeUndefined();
  });
});

describe('saved observer brokers', () => {
  it('round-trips a picker id', () => {
    expect(savedObserverPresetId(7)).toBe('saved:7');
    expect(parseSavedObserverPresetId('saved:7')).toBe(7);
    expect(parseSavedObserverPresetId('meshmapper')).toBeNull();
    expect(parseSavedObserverPresetId('saved:0')).toBeNull();
    expect(parseSavedObserverPresetId('saved:abc')).toBeNull();
  });

  it('builds a row from a signed-token saved broker', () => {
    const row = observerBrokerFormFromSaved({
      name: 'FL Mesh',
      url: 'wss://mcmqtt.jntconnections.com:443',
      authMode: 'token',
      tokenAudience: 'mcmqtt.jntconnections.com',
      verifyTls: true,
    });
    expect(row).toMatchObject({
      url: 'wss://mcmqtt.jntconnections.com:443',
      authMode: 'token',
      tokenAudience: 'mcmqtt.jntconnections.com',
      label: 'FL Mesh',
      verifyTls: true,
      ownerPublicKey: '',
      ownerEmail: '',
    });
    const result = buildObserverConfig({ enabled: true, iataCode: 'MIA', brokers: [row] });
    expect(result.error).toBeUndefined();
  });

  it('builds a row from a username/password saved broker, with no audience', () => {
    const row = observerBrokerFormFromSaved({
      name: 'Regional',
      url: 'mqtts://broker.example.org:8883',
      authMode: 'password',
      tokenAudience: 'ignored',
      verifyTls: false,
    });
    expect(row).toMatchObject({ authMode: 'password', tokenAudience: '', verifyTls: false, label: 'Regional' });
  });

  it('saves only the reusable fields, named by label or else host', () => {
    const row = {
      ...observerBrokerFormFromPreset(findObserverBrokerPreset('meshomatic')!),
      ownerPublicKey: 'AB'.repeat(32),
      ownerEmail: 'me@example.org',
      tokenTtlSeconds: '3600',
    };
    expect(savedObserverBrokerFromForm(row)).toEqual({
      name: 'Meshomatic US East',
      url: 'wss://us-east.meshomatic.net:443/mqtt',
      authMode: 'token',
      tokenAudience: 'us-east.meshomatic.net',
      verifyTls: true,
    });
    expect(savedObserverBrokerFromForm({ ...row, label: '' }).name).toBe('us-east.meshomatic.net');
    expect(savedObserverBrokerFromForm({ ...row, authMode: 'password' }).tokenAudience).toBeNull();
  });
});
