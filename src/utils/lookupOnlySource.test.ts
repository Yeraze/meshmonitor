import { describe, it, expect } from 'vitest';
import {
  isLookupOnlySource,
  isTopicWiderThanCountryRoot,
  isValidLookupRetentionDays,
  resolveLookupRetentionDays,
  wideLookupTopics,
} from './lookupOnlySource';

describe('isLookupOnlySource (#6800)', () => {
  it('is true only for an mqtt_bridge with config.lookupOnly === true', () => {
    expect(isLookupOnlySource({ type: 'mqtt_bridge', config: { lookupOnly: true } })).toBe(true);
    expect(isLookupOnlySource({ type: 'mqtt_bridge', config: { lookupOnly: false } })).toBe(false);
    expect(isLookupOnlySource({ type: 'mqtt_bridge', config: {} })).toBe(false);
    expect(isLookupOnlySource({ type: 'mqtt_broker', config: { lookupOnly: true } })).toBe(false);
    expect(isLookupOnlySource({ type: 'meshtastic_tcp', config: { lookupOnly: true } })).toBe(false);
    expect(isLookupOnlySource(null)).toBe(false);
  });

  it('honours the top-level flag GET /api/sources sets when config is withheld', () => {
    expect(isLookupOnlySource({ type: 'mqtt_bridge', lookupOnly: true })).toBe(true);
  });
});

describe('lookup retention days (#6800)', () => {
  it('defaults to 7 and clamps to 1–30', () => {
    expect(resolveLookupRetentionDays({})).toBe(7);
    expect(resolveLookupRetentionDays(null)).toBe(7);
    expect(resolveLookupRetentionDays({ lookupRetentionDays: 3 })).toBe(3);
    expect(resolveLookupRetentionDays({ lookupRetentionDays: 0 })).toBe(1);
    expect(resolveLookupRetentionDays({ lookupRetentionDays: 99 })).toBe(30);
    expect(resolveLookupRetentionDays({ lookupRetentionDays: 'x' })).toBe(7);
  });

  it('validates stored values as whole days from 1 to 30', () => {
    expect(isValidLookupRetentionDays(1)).toBe(true);
    expect(isValidLookupRetentionDays(30)).toBe(true);
    expect(isValidLookupRetentionDays(0)).toBe(false);
    expect(isValidLookupRetentionDays(31)).toBe(false);
    expect(isValidLookupRetentionDays(2.5)).toBe(false);
    expect(isValidLookupRetentionDays('7')).toBe(false);
  });
});

describe('scope guard heuristic (#6800)', () => {
  it.each(['#', 'msh/#', 'msh/+/#', '+/#', 'msh/US/#', 'msh/us/#', 'msh/EU_868/#', 'msh/US/+/#'])(
    'warns for %s',
    (topic) => expect(isTopicWiderThanCountryRoot(topic)).toBe(true),
  );

  it.each(['msh/CA/#', 'msh/US/TX/#', 'msh/US/FL/2/e/LongFast/#', 'msh/ANZ/#', 'msh/US/TX', ''])(
    'does not warn for %s',
    (topic) => expect(isTopicWiderThanCountryRoot(topic)).toBe(false),
  );

  it('lists only the wide topics, trimmed', () => {
    expect(wideLookupTopics([' msh/# ', 'msh/CA/#', '', 'msh/US/#'])).toEqual(['msh/#', 'msh/US/#']);
  });
});
