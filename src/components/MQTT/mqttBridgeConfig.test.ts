import { describe, it, expect } from 'vitest';
import {
  buildBridgeConfig,
  formFromBridgeConfig,
  emptyBridgeForm,
  rewriteRowsFromConfig,
  type BridgeConfigForm,
} from './mqttBridgeConfig';

describe('mqttBridgeConfig — single-mode Client ID (#5893)', () => {
  const single = (over: Partial<BridgeConfigForm> = {}): BridgeConfigForm => ({
    ...emptyBridgeForm(),
    url: 'mqtt://strict-broker.example:1883',
    forwardingMode: 'single',
    ...over,
  });

  it('writes upstream.clientId in single mode', () => {
    const { config } = buildBridgeConfig(single({ clientId: '!a1b2c3d4' }), { editing: false });
    expect(config?.upstream.clientId).toBe('!a1b2c3d4');
  });

  it('omits a blank clientId', () => {
    const { config } = buildBridgeConfig(single({ clientId: '  ' }), { editing: false });
    expect(config?.upstream).not.toHaveProperty('clientId');
  });

  it('drops clientId outside single mode', () => {
    const { config } = buildBridgeConfig(
      single({ forwardingMode: 'per_gateway', clientId: '!a1b2c3d4' }),
      { editing: true, base: { forwardingMode: 'single', upstream: { url: 'x', clientId: '!a1b2c3d4' } } },
    );
    expect(config?.upstream).not.toHaveProperty('clientId');
  });

  it('rejects a malformed clientId', () => {
    const { error } = buildBridgeConfig(single({ clientId: 'mm-bridge-1' }), { editing: false });
    expect(error?.key).toBe('source.form.error_mqtt_bridge_client_id');
  });

  it('keeps the stored clientId when the caller does not manage it (modal)', () => {
    const { config } = buildBridgeConfig(
      { url: 'mqtt://strict-broker.example:1883' },
      { editing: true, base: { forwardingMode: 'single', upstream: { url: 'x', clientId: '!0000beef' } } },
    );
    expect(config?.upstream.clientId).toBe('!0000beef');
  });

  it('hydrates the form from the stored config', () => {
    const form = formFromBridgeConfig({ forwardingMode: 'single', upstream: { url: 'x', clientId: '!0000beef' } });
    expect(form.clientId).toBe('!0000beef');
    expect(formFromBridgeConfig({}).clientId).toBe('');
  });
});

describe('mqttBridgeConfig', () => {
  describe('buildBridgeConfig', () => {
    it('requires an upstream URL', () => {
      const form = { ...emptyBridgeForm(), url: '' };
      const { error, config } = buildBridgeConfig(form, { editing: false });
      expect(config).toBeUndefined();
      expect(error?.key).toBe('source.form.error_mqtt_url_required');
    });

    it('serializes a minimal standalone bridge with defaults omitted', () => {
      const form = { ...emptyBridgeForm(), url: 'mqtt://broker:1883' };
      const { config } = buildBridgeConfig(form, { editing: false });
      expect(config).toEqual({
        upstream: { url: 'mqtt://broker:1883', username: undefined, password: undefined },
        subscriptions: ['msh/#'],
      });
      // Non-default keys must be absent.
      expect(config).not.toHaveProperty('mode');
      expect(config).not.toHaveProperty('forwardingMode');
      expect(config).not.toHaveProperty('ignoreOkToMqtt');
      expect(config).not.toHaveProperty('dropAutomationUplinks');
      expect(config).not.toHaveProperty('brokerSourceId');
    });

    it('serializes non-default mode/forwarding/ignore and splits subscriptions', () => {
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        subscriptions: 'msh/US/#\n  msh/EU/#  \n\n',
        mode: 'publish_only',
        forwardingMode: 'single',
        ignoreOkToMqtt: true,
        dropAutomationUplinks: true,
      };
      const { config } = buildBridgeConfig(form, { editing: false });
      expect(config?.dropAutomationUplinks).toBe(true);
      expect(config?.subscriptions).toEqual(['msh/US/#', 'msh/EU/#']);
      expect(config?.mode).toBe('publish_only');
      expect(config?.forwardingMode).toBe('single');
      expect(config?.ignoreOkToMqtt).toBe(true);
    });

    it('writes uplinkFilters.channels.allow for a channel multiselect (#3294)', () => {
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        uplinkChannels: ['LongFast', 'Telemetry'],
      };
      const { config } = buildBridgeConfig(form, { editing: false });
      expect(config?.uplinkFilters).toEqual({
        channels: { allow: ['LongFast', 'Telemetry'] },
      });
    });

    it('removes uplinkFilters.channels when no channels are selected', () => {
      const base = { uplinkFilters: { channels: { allow: ['Old'] } } };
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        uplinkChannels: [],
      };
      const { config } = buildBridgeConfig(form, { editing: true, base });
      expect(config).not.toHaveProperty('uplinkFilters');
    });

    it('keeps channel allow-list and topic filter together in uplinkFilters', () => {
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        uplinkChannels: ['LongFast'],
        uplinkTopicMode: 'block',
        uplinkTopics: 'msh/CA/#',
      };
      const { config } = buildBridgeConfig(form, { editing: false });
      expect(config?.uplinkFilters).toEqual({
        channels: { allow: ['LongFast'] },
        topics: { block: ['msh/CA/#'] },
      });
    });

    it('trims and drops blank channel names', () => {
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        uplinkChannels: ['  LongFast  ', '', '   '],
      };
      const { config } = buildBridgeConfig(form, { editing: false });
      expect(config?.uplinkFilters).toEqual({ channels: { allow: ['LongFast'] } });
    });

    it('writes uplinkFilters.topics.allow for a publish allow-list (#3294)', () => {
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        uplinkTopicMode: 'allow',
        uplinkTopics: 'msh/US/FL/+/+/LongFast/#',
      };
      const { config } = buildBridgeConfig(form, { editing: false });
      expect(config?.uplinkFilters).toEqual({
        topics: { allow: ['msh/US/FL/+/+/LongFast/#'] },
      });
    });

    it('writes uplinkFilters.topics.block for a publish block-list and clears allow', () => {
      const base = { uplinkFilters: { topics: { allow: ['old'] } } };
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        uplinkTopicMode: 'block',
        uplinkTopics: 'msh/CA/#',
      };
      const { config } = buildBridgeConfig(form, { editing: true, base });
      expect(config?.uplinkFilters).toEqual({ topics: { block: ['msh/CA/#'] } });
    });

    it('removes uplinkFilters when the publish filter is turned off', () => {
      const base = { uplinkFilters: { topics: { allow: ['x'] } } };
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        uplinkTopicMode: 'off',
        uplinkTopics: '',
      };
      const { config } = buildBridgeConfig(form, { editing: true, base });
      expect(config).not.toHaveProperty('uplinkFilters');
    });

    it('preserves all advanced fields when the modal posts only the basics', () => {
      // The lightweight modal sends just broker/url/creds/subscriptions.
      const base = {
        brokerSourceId: 'broker-1',
        upstream: { url: 'mqtt://old:1883', username: 'old', password: 'secret' },
        subscriptions: ['msh/#'],
        mode: 'subscribe_only',
        forwardingMode: 'single',
        ignoreOkToMqtt: true,
        downlinkFilters: { topics: { block: ['msh/CA/#'] }, geo: { minLat: 1 } },
        uplinkFilters: { channels: { allow: ['LongFast'] } },
        downlinkTopicRewrite: { from: 'msh/US', to: 'msh/local' },
      };
      const { config } = buildBridgeConfig(
        {
          brokerId: 'broker-1',
          url: 'mqtt://new:1883',
          username: 'new',
          password: '',
          subscriptions: 'msh/US/#',
        },
        { editing: true, base },
      );
      // Basics updated:
      expect(config?.upstream.url).toBe('mqtt://new:1883');
      expect(config?.upstream.username).toBe('new');
      expect(config?.subscriptions).toEqual(['msh/US/#']);
      // Everything the modal doesn't render is preserved verbatim:
      expect(config?.mode).toBe('subscribe_only');
      expect(config?.forwardingMode).toBe('single');
      expect(config?.ignoreOkToMqtt).toBe(true);
      expect(config?.downlinkFilters).toEqual({ topics: { block: ['msh/CA/#'] }, geo: { minLat: 1 } });
      expect(config?.uplinkFilters).toEqual({ channels: { allow: ['LongFast'] } });
      expect(config?.downlinkTopicRewrite).toEqual({ from: 'msh/US', to: 'msh/local' });
    });

    it('preserves base.uplinkFilters when the caller does not manage uplink (modal)', () => {
      const base = { uplinkFilters: { topics: { block: ['keep'] } } };
      // Modal-style form: uplinkTopicMode omitted.
      const form = { ...emptyBridgeForm(), url: 'mqtt://broker:1883' };
      delete (form as Partial<BridgeConfigForm>).uplinkChannels;
      delete (form as Partial<BridgeConfigForm>).uplinkTopicMode;
      delete (form as Partial<BridgeConfigForm>).uplinkTopics;
      const { config } = buildBridgeConfig(form, { editing: true, base });
      expect(config?.uplinkFilters).toEqual({ topics: { block: ['keep'] } });
    });

    it('preserves unmanaged downlink subkeys while updating topics.block', () => {
      const base = { downlinkFilters: { nodes: { block: ['!deadbeef'] } } };
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        useTopicBlock: true,
        topicBlock: 'msh/CA/QC/#',
      };
      const { config } = buildBridgeConfig(form, { editing: true, base });
      expect(config?.downlinkFilters).toEqual({
        nodes: { block: ['!deadbeef'] },
        topics: { block: ['msh/CA/QC/#'] },
      });
    });

    it('rejects non-numeric geo bounds', () => {
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        useGeo: true,
        geo: { minLat: 'abc', maxLat: '', minLng: '', maxLng: '' },
      };
      const { error } = buildBridgeConfig(form, { editing: false });
      expect(error?.key).toBe('source.form.error_geo_invalid');
    });

    it('writes downlink geo bounds', () => {
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        useGeo: true,
        geo: { minLat: '25', maxLat: '31', minLng: '-87', maxLng: '-80' },
      };
      const { config } = buildBridgeConfig(form, { editing: false });
      expect(config?.downlinkFilters?.geo).toEqual({
        minLat: 25,
        maxLat: 31,
        minLng: -87,
        maxLng: -80,
      });
    });

    it('omits the password on edit so the server preserves the stored one', () => {
      const form: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        username: 'me',
        password: '',
      };
      const { config } = buildBridgeConfig(form, {
        editing: true,
        base: { upstream: { url: 'mqtt://broker:1883', username: 'me', password: 'secret' } },
      });
      expect(config?.upstream.password).toBeUndefined();
      // Round-trips through JSON without leaking the stored password.
      expect(JSON.parse(JSON.stringify(config)).upstream).not.toHaveProperty('password');
    });

    it('emits topic rewrites only when attached to a parent broker', () => {
      const attached: BridgeConfigForm = {
        ...emptyBridgeForm(),
        url: 'mqtt://broker:1883',
        brokerId: 'broker-1',
        downlinkRewrite: [{ from: 'msh/US', to: 'msh/local' }],
        uplinkRewrite: [{ from: '', to: '' }],
      };
      const a = buildBridgeConfig(attached, { editing: false });
      expect(a.config?.downlinkTopicRewrite).toEqual({ from: 'msh/US', to: 'msh/local' });
      expect(a.config).not.toHaveProperty('uplinkTopicRewrite');

      const standalone: BridgeConfigForm = {
        ...attached,
        brokerId: '',
      };
      const s = buildBridgeConfig(standalone, { editing: false });
      expect(s.config).not.toHaveProperty('downlinkTopicRewrite');
    });

    // #6516: one rule is saved as the legacy object so older versions can read it.
    it('saves one rule as an object and two or more as a list', () => {
      const one = buildBridgeConfig(
        {
          ...emptyBridgeForm(),
          url: 'mqtt://broker:1883',
          brokerId: 'broker-1',
          downlinkRewrite: [{ from: ' root/b1/ ', to: 'local' }, { from: '', to: '' }],
        },
        { editing: false },
      );
      expect(one.config?.downlinkTopicRewrite).toEqual({ from: 'root/b1/', to: 'local' });

      const two = buildBridgeConfig(
        {
          ...emptyBridgeForm(),
          url: 'mqtt://broker:1883',
          brokerId: 'broker-1',
          downlinkRewrite: [
            { from: 'root/b1', to: 'local' },
            { from: 'root/b2', to: 'local' },
          ],
        },
        { editing: false },
      );
      expect(two.config?.downlinkTopicRewrite).toEqual([
        { from: 'root/b1', to: 'local' },
        { from: 'root/b2', to: 'local' },
      ]);
    });

    it('rejects a rule with only one side filled in', () => {
      const { error } = buildBridgeConfig(
        {
          ...emptyBridgeForm(),
          url: 'mqtt://broker:1883',
          brokerId: 'broker-1',
          uplinkRewrite: [{ from: 'local', to: '' }],
        },
        { editing: false },
      );
      expect(error?.key).toBe('source.form.error_rewrite_incomplete');
    });

    it('ignores a half-filled row on a standalone bridge, where rewrites are hidden and dropped', () => {
      const { config, error } = buildBridgeConfig(
        { ...emptyBridgeForm(), url: 'mqtt://broker:1883', brokerId: '', uplinkRewrite: [{ from: 'x', to: '' }] },
        { editing: false },
      );
      expect(error).toBeUndefined();
      expect(config).not.toHaveProperty('uplinkTopicRewrite');
    });

    it('drops the fan-out flag when it is turned off, and keeps it when unmanaged', () => {
      const base = { brokerSourceId: 'broker-1', uplinkRewriteFanOut: true };
      const off = buildBridgeConfig(
        { url: 'mqtt://broker:1883', uplinkRewriteFanOut: false },
        { editing: true, base },
      );
      expect(off.config).not.toHaveProperty('uplinkRewriteFanOut');
      const kept = buildBridgeConfig({ url: 'mqtt://broker:1883' }, { editing: true, base });
      expect(kept.config?.uplinkRewriteFanOut).toBe(true);
    });
  });

  describe('rewriteRowsFromConfig', () => {
    it('reads a legacy object, a list, or nothing', () => {
      expect(rewriteRowsFromConfig({ from: 'a', to: 'b' })).toEqual([{ from: 'a', to: 'b' }]);
      expect(rewriteRowsFromConfig([{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }])).toHaveLength(2);
      expect(rewriteRowsFromConfig(undefined)).toEqual([]);
    });
  });

  describe('round-trip', () => {
    it('formFromBridgeConfig(buildBridgeConfig(form)) preserves all managed fields', () => {
      const form: BridgeConfigForm = {
        brokerId: 'broker-1',
        url: 'mqtt://broker:1883',
        username: 'user',
        password: '', // not persisted in config output
        subscriptions: 'msh/US/#\nmsh/EU/#',
        mode: 'subscribe_only',
        forwardingMode: 'single',
        ignoreOkToMqtt: true,
        dropAutomationUplinks: true,
        skipRaise: true,
        relayOtherBridges: true,
        useTopicBlock: true,
        topicBlock: 'msh/CA/#',
        useGeo: true,
        geo: { minLat: '25', maxLat: '31', minLng: '-87', maxLng: '-80' },
        uplinkChannels: ['LongFast', 'Telemetry'],
        uplinkTopicMode: 'allow',
        uplinkTopics: 'msh/US/FL/+/+/LongFast/#',
        downlinkRewrite: [{ from: 'msh/US', to: 'msh/local' }],
        uplinkRewrite: [
          { from: 'msh/local', to: 'msh/US' },
          { from: 'msh/local', to: 'msh/EU' },
        ],
        uplinkRewriteFanOut: true,
        clientId: '!a1b2c3d4',
        // #6800: lookup-only needs a standalone bridge, so off here.
        lookupOnly: false,
        lookupRetentionDays: '7',
        additionalUpstreams: [],
      };
      const { config } = buildBridgeConfig(form, { editing: false });
      const round = formFromBridgeConfig(config);
      expect(round).toEqual({ ...form, password: '' });
    });
  });

  describe('lookup-only (#6800)', () => {
    const base = { url: 'mqtt://broker:1883', subscriptions: 'msh/CA/#' };

    it('saves the flag and retention on a standalone bridge, and round-trips them', () => {
      const { config, error } = buildBridgeConfig({ ...base, brokerId: '', lookupOnly: true, lookupRetentionDays: '3' }, { editing: false });
      expect(error).toBeUndefined();
      expect(config).toMatchObject({ lookupOnly: true, lookupRetentionDays: 3 });
      const form = formFromBridgeConfig(config);
      expect(form.lookupOnly).toBe(true);
      expect(form.lookupRetentionDays).toBe('3');
    });

    it('refuses a parent broker and an out-of-range retention', () => {
      expect(buildBridgeConfig({ ...base, brokerId: 'b1', lookupOnly: true }, { editing: false }).error?.key)
        .toBe('mqtt_bridge_config.lookup_only_error_broker');
      expect(buildBridgeConfig({ ...base, brokerId: '', lookupOnly: true, lookupRetentionDays: '31' }, { editing: false }).error?.key)
        .toBe('mqtt_bridge_config.lookup_only_error_retention');
    });

    it('clears both keys when turned off, and keeps them when the caller does not manage them', () => {
      const stored = { ...base, upstream: { url: base.url }, lookupOnly: true, lookupRetentionDays: 5 };
      const off = buildBridgeConfig({ url: base.url, lookupOnly: false }, { editing: true, base: stored }).config!;
      expect(off.lookupOnly).toBeUndefined();
      expect(off.lookupRetentionDays).toBeUndefined();
      const kept = buildBridgeConfig({ url: base.url }, { editing: true, base: stored }).config!;
      expect(kept).toMatchObject({ lookupOnly: true, lookupRetentionDays: 5 });
    });
  });
});

describe('additional upstreams (#6800 Phase 2B)', async () => {
  const m = await import('./mqttBridgeConfig');
  const base = {
    upstream: { url: 'mqtt://a.example' },
    subscriptions: ['msh/CA/#'],
    lookupOnly: true,
    additionalUpstreams: [{ url: 'mqtt://b.example', username: 'ub', password: 'stored' }],
  };
  const row = (url: string, extra: Partial<import('./mqttBridgeConfig').BridgeUpstreamStrings> = {}) =>
    ({ ...m.emptyUpstreamRow(), url, ...extra });

  it('hydrates rows without passwords', () => {
    expect(m.formFromBridgeConfig(base).additionalUpstreams).toEqual([
      { url: 'mqtt://b.example', username: 'ub', password: '', clientId: '' },
    ]);
  });

  it('builds the list: blank URLs dropped, blank password left out, typed one kept', () => {
    const form = { ...m.formFromBridgeConfig(base) };
    form.additionalUpstreams = [row('mqtt://b.example', { username: 'ub' }), row(' '), row('mqtt://c.example', { password: 'new', clientId: '!0000cafe' })];
    expect(m.buildBridgeConfig(form, { editing: true, base }).config?.additionalUpstreams).toEqual([
      { url: 'mqtt://b.example', username: 'ub' },
      { url: 'mqtt://c.example', password: 'new', clientId: '!0000cafe' },
    ]);
  });

  it('refuses more than 3 brokers and a bad Client ID', () => {
    const form = { ...m.formFromBridgeConfig(base) };
    form.additionalUpstreams = [row('mqtt://1'), row('mqtt://2'), row('mqtt://3'), row('mqtt://4')];
    expect(m.buildBridgeConfig(form, { editing: true, base }).error?.key).toBe('mqtt_bridge_config.additional_brokers_error_max');
    form.additionalUpstreams = [row('mqtt://1', { clientId: 'nope' })];
    expect(m.buildBridgeConfig(form, { editing: true, base }).error?.key).toBe('source.form.error_mqtt_bridge_client_id');
  });

  it('drops the list when Lookup-only is turned off, and keeps it when the caller does not manage it', () => {
    const off = { ...m.formFromBridgeConfig(base), lookupOnly: false };
    expect(m.buildBridgeConfig(off, { editing: true, base }).config).not.toHaveProperty('additionalUpstreams');
    const modal = { url: 'mqtt://a.example', subscriptions: 'msh/CA/#' };
    expect(m.buildBridgeConfig(modal, { editing: true, base }).config?.additionalUpstreams).toEqual(base.additionalUpstreams);
  });
});
