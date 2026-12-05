import { describe, it, expect } from 'vitest';
import en from '../../../public/locales/en.json';
import { describeOverlapWarning } from './mqttOverlapText';
import type { MqttOverlapWarning } from '../../utils/mqttOverlap';
import type { TranslateFn } from '../../types/translate';

function fill(template: string, options: Record<string, unknown>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ''));
}

/** A `t` that reads en.json and fills `{{vars}}`, like the real one. */
const t: TranslateFn = (...args) => {
  const [key, opts] = args as [string, Record<string, unknown> | undefined];
  const options = typeof opts === 'object' && opts ? opts : {};
  const template = (en as Record<string, string>)[key] ?? String(options.defaultValue ?? key);
  return fill(template, options);
};

/** A `t` that only has the inline defaults, to prove they match en.json. */
const defaultsOnly: TranslateFn = (...args) => {
  const [key, opts] = args as [string, Record<string, unknown> | undefined];
  const options = typeof opts === 'object' && opts ? opts : {};
  return fill(String(options.defaultValue ?? key), options);
};

const s = (id: string, name: string) => ({ id, name });

const cases: MqttOverlapWarning[] = [
  { kind: 'shared_broker', severity: 'warning', sources: [s('a', 'Alpha'), s('b', 'Beta')], topic: 'msh/US/#' },
  { kind: 'node_direct', severity: 'warning', sources: [s('n', 'Roof'), s('b', 'Beta')], topic: 'msh/#' },
  { kind: 'multiple_downlinks', severity: 'warning', sources: [s('a', 'Alpha'), s('b', 'Beta'), s('p', 'Hub')], topic: 'msh/US/FL/#' },
  { kind: 'multiple_downlinks', severity: 'info', sources: [s('n1', 'Roof'), s('n2', 'Car'), s('p', 'Hub')] },
  { kind: 'bridge_loop', severity: 'warning', sources: [s('a', 'Alpha'), s('b', 'Beta')] },
  { kind: 'node_unverified', severity: 'info', sources: [s('n', 'Roof')], reason: 'not_loaded' },
  { kind: 'node_unverified', severity: 'info', sources: [s('n', 'Roof')], reason: 'no_permission' },
];

describe('describeOverlapWarning', () => {
  it.each(cases)('$kind/$severity names every source and leaves no placeholder', (w) => {
    const text = describeOverlapWarning(t, w);
    for (const src of w.sources) expect(text).toContain(src.name);
    if (w.topic) expect(text).toContain(w.topic);
    expect(text).not.toMatch(/\{\{|mqtt_overlap\./);
    // The inline default and en.json say the same thing.
    expect(describeOverlapWarning(defaultsOnly, w)).toBe(text);
  });

  it('never calls an unverified node clean', () => {
    const text = describeOverlapWarning(t, cases[5]);
    expect(text).toMatch(/Could not check/);
    expect(text).toMatch(/not a clean result/);
  });
});
