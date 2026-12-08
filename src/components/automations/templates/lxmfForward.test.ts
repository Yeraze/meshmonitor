import { describe, it, expect } from 'vitest';
import {
  mtLxmfForwardTemplate, mtLxmfTwoWayTemplate, parseLxmfHashes, normalizeNodeId, LXMF_FORWARD_TAG,
  INBOUND_RATE_LIMIT_DEFAULT, INBOUND_RATE_LIMIT_WINDOW_SECONDS,
  OUTBOUND_RATE_LIMIT_DEFAULT, OUTBOUND_RATE_LIMIT_WINDOW_SECONDS,
} from './lxmfForward';
import { prepareTemplateInstall } from './install';
import { validateAutomationGraph, type AutomationGraph, type AutomationNode } from '../../../types/automation';
import type { BuiltAutomation } from './types';
import { UI_ICON_DEFINITIONS } from '../../icons';
import { decompile } from '../compile';

const H1 = 'a'.repeat(32);
const H2 = '0123456789abcdef0123456789abcdef';

const BASE = {
  mtSource: ['mt1'],
  mtChannel: [{ name: 'Greenhouse', protocol: 'meshtastic' }],
  retSource: ['ret1'],
  lxmfHashes: `${H1}\n${H2.toUpperCase()}`,
};

const byType = (g: AutomationGraph, type: string): AutomationNode[] => g.nodes.filter((n) => n.type === type);
const trigger = (g: AutomationGraph) => byType(g, 'trigger.message')[0];

function asList(built: BuiltAutomation | BuiltAutomation[]): BuiltAutomation[] {
  return Array.isArray(built) ? built : [built];
}

describe('parseLxmfHashes / normalizeNodeId', () => {
  it('splits on newlines, commas and spaces, lowercases and de-duplicates', () => {
    expect(parseLxmfHashes(` ${H1.toUpperCase()}, ${H2}\n${H1} `)).toEqual([H1, H2]);
    expect(parseLxmfHashes(`<${H1}>`)).toEqual([H1]);
    expect(parseLxmfHashes(undefined)).toEqual([]);
  });
  it('normalises node ids to !lowercase', () => {
    expect(normalizeNodeId('!A1B2C3D4')).toBe('!a1b2c3d4');
    expect(normalizeNodeId('a1b2c3d4')).toBe('!a1b2c3d4');
    expect(normalizeNodeId('  ')).toBeUndefined();
  });
});

describe('mtLxmfForwardTemplate (one-way)', () => {
  it('has metadata with a real UiIcon and required params', () => {
    expect(mtLxmfForwardTemplate.icon in UI_ICON_DEFINITIONS).toBe(true);
    expect(mtLxmfForwardTemplate.required).toEqual(['mtSource', 'mtChannel', 'retSource', 'lxmfHashes']);
    const byName = Object.fromEntries(mtLxmfForwardTemplate.params.map((p) => [p.name, p]));
    expect(byName.retSource.protocolFilter).toBe('reticulum');
    expect(byName.mtSource.protocolFilter).toBe('meshtastic');
    expect(byName.mtChannel.warningWhenEncrypted).toMatch(/encryption/);
  });

  it('builds one valid rule: guard, isDM, source, and one LXMF send per hash', () => {
    const built = asList(mtLxmfForwardTemplate.build(BASE));
    expect(built).toHaveLength(1);
    const g = built[0].config;
    expect(validateAutomationGraph(g).valid).toBe(true);

    const t = trigger(g);
    expect(t.params?.rateLimit).toEqual({ maxActions: OUTBOUND_RATE_LIMIT_DEFAULT, windowSeconds: OUTBOUND_RATE_LIMIT_WINDOW_SECONDS });
    expect(t.params?.channels).toEqual([{ name: 'Greenhouse', protocol: 'meshtastic' }]);
    expect(t.params?.includeSelf).toBe(true);

    expect(byType(g, 'condition.sourceFilter').map((n) => n.params?.sourceIds)).toEqual([['mt1']]);
    expect(byType(g, 'condition.numeric').map((n) => n.params)).toEqual([{ field: 'isDM', op: '==', value: '0' }]);
    const strings = byType(g, 'condition.string').map((n) => n.params);
    expect(strings).toEqual([{ field: 'text', op: 'notContains', value: LXMF_FORWARD_TAG }]);

    const sends = byType(g, 'action.sendMessage');
    expect(sends.map((n) => n.params?.to)).toEqual([H1, H2]);
    for (const s of sends) {
      expect(s.params?.sourceIds).toEqual(['ret1']);
      expect(String(s.params?.text).startsWith(LXMF_FORWARD_TAG)).toBe(true);
      expect(s.params?.channels).toBeUndefined();
    }
    // Stays editable in the friendly builder.
    expect(decompile(g)).not.toBeNull();
  });

  it('adds a sender filter and honours the rate-limit override', () => {
    const g = asList(mtLxmfForwardTemplate.build({ ...BASE, senderNode: '!A1B2C3D4', rateLimitMax: '3' }))[0].config;
    expect(byType(g, 'condition.string').map((n) => n.params)).toContainEqual({ field: 'fromId', op: 'eq', value: '!a1b2c3d4' });
    expect(trigger(g).params?.rateLimit).toEqual({ maxActions: 3, windowSeconds: OUTBOUND_RATE_LIMIT_WINDOW_SECONDS });
  });

  it('refuses malformed hashes and node ids at install', () => {
    const bad = prepareTemplateInstall(mtLxmfForwardTemplate, { ...BASE, lxmfHashes: `${H1} nothex`, senderNode: 'bob' }, 'x', 'y');
    expect('errors' in bad && bad.errors).toEqual([
      'Not an LXMF address (32 hex characters): nothex',
      'Not a Meshtastic node id (like !a1b2c3d4): bob',
    ]);
    const ok = prepareTemplateInstall(mtLxmfForwardTemplate, BASE, 'Greenhouse to phone', 'd');
    expect('list' in ok && ok.list.map((a) => a.name)).toEqual(['Greenhouse to phone']);
  });
});

describe('mtLxmfTwoWayTemplate', () => {
  it('installs a pair: outbound forward + allowlisted inbound', () => {
    expect(mtLxmfTwoWayTemplate.multi).toBe(true);
    expect(mtLxmfTwoWayTemplate.icon in UI_ICON_DEFINITIONS).toBe(true);
    const [out, inbound] = asList(mtLxmfTwoWayTemplate.build(BASE));
    expect(out.name).toBe('MT_to_LXMF_Forward');
    expect(inbound.name).toBe('LXMF_to_MT_Channel');
    for (const a of [out, inbound]) expect(validateAutomationGraph(a.config).valid).toBe(true);
    expect(byType(out.config, 'action.sendMessage').map((n) => n.params?.to)).toEqual([H1, H2]);
  });

  it('inbound: one allowlist branch per hash, guard, self-origin guard kept, 5 / 600 s', () => {
    const inbound = asList(mtLxmfTwoWayTemplate.build(BASE))[1].config;
    const t = trigger(inbound);
    expect(t.params?.rateLimit).toEqual({ maxActions: INBOUND_RATE_LIMIT_DEFAULT, windowSeconds: INBOUND_RATE_LIMIT_WINDOW_SECONDS });
    expect(INBOUND_RATE_LIMIT_DEFAULT).toBe(5);
    expect(INBOUND_RATE_LIMIT_WINDOW_SECONDS).toBe(600);
    expect(t.params?.includeSelf).toBeUndefined();
    // Channel filters on the trigger would make it blind to LXMF.
    expect(t.params?.channels).toBeUndefined();

    const allow = byType(inbound, 'condition.string')
      .filter((n) => n.params?.field === 'fromId')
      .map((n) => n.params?.value);
    expect(allow).toEqual([H1, H2]);
    expect(byType(inbound, 'condition.string').filter((n) => n.params?.op === 'notContains' && n.params?.value === LXMF_FORWARD_TAG)).toHaveLength(2);
    expect(byType(inbound, 'condition.sourceFilter').every((n) => (n.params?.sourceIds as string[])[0] === 'ret1')).toBe(true);

    const sends = byType(inbound, 'action.sendMessage');
    expect(sends).toHaveLength(2);
    for (const s of sends) {
      expect(s.params?.sourceIds).toEqual(['mt1']);
      expect(s.params?.channels).toEqual([{ name: 'Greenhouse', protocol: 'meshtastic' }]);
      expect(s.params?.to).toBeUndefined();
    }

    // Each branch's allowlist condition sits on the path to its own send.
    const form = decompile(inbound);
    expect(form?.rules.map((r) => r.conditions.find((c) => c.params.field === 'fromId')?.params.value)).toEqual([H1, H2]);
  });

  it('inbound rate limit is editable and warns about airtime next to the field', () => {
    const field = mtLxmfTwoWayTemplate.params.find((p) => p.name === 'inboundRateLimitMax');
    expect(field?.advanced).toBeFalsy();
    expect(field?.warning).toMatch(/airtime/);
    const inbound = asList(mtLxmfTwoWayTemplate.build({ ...BASE, inboundRateLimitMax: 2 }))[1].config;
    expect(trigger(inbound).params?.rateLimit).toEqual({ maxActions: 2, windowSeconds: 600 });
  });

  it('uses only the first channel picked for both directions', () => {
    const [out, inbound] = asList(mtLxmfTwoWayTemplate.build({
      ...BASE,
      mtChannel: [{ name: 'A', protocol: 'meshtastic' }, { name: 'B', protocol: 'meshtastic' }],
    }));
    expect(trigger(out.config).params?.channels).toEqual([{ name: 'A', protocol: 'meshtastic' }]);
    expect(byType(inbound.config, 'action.sendMessage')[0].params?.channels).toEqual([{ name: 'A', protocol: 'meshtastic' }]);
  });
});
