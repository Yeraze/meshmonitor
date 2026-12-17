import { describe, it, expect } from 'vitest';
import {
  LookupOnlyDedupe,
  lookupOnlyBrokerId,
  LOOKUP_ONLY_DEDUPE_WINDOW_MS,
} from './lookupOnlyMultiBroker.js';

describe('lookupOnlyBrokerId (#6800 Phase 2B)', () => {
  it('keeps scheme, host and port; drops credentials, path and query', () => {
    expect(lookupOnlyBrokerId('mqtts://user:pw@MQTT.Example.org:8883/x?token=1')).toBe('mqtts://mqtt.example.org:8883');
  });

  it('fills the default port and reads a bare host like the bridge does', () => {
    expect(lookupOnlyBrokerId('mqtt://broker.example')).toBe('mqtt://broker.example:1883');
    expect(lookupOnlyBrokerId('broker.example')).toBe('mqtt://broker.example:1883');
    expect(lookupOnlyBrokerId('broker.example:8883')).toBe('mqtts://broker.example:8883');
    expect(lookupOnlyBrokerId('wss://broker.example')).toBe('wss://broker.example:443');
  });
});

describe('LookupOnlyDedupe (#6800 Phase 2B)', () => {
  function make(maxEntries = 50_000) {
    let now = 1_000_000;
    const d = new LookupOnlyDedupe(LOOKUP_ONLY_DEDUPE_WINDOW_MS, maxEntries, () => now);
    return { d, advance: (ms: number) => { now += ms; } };
  }

  it('flags a second copy inside the window, not the first', () => {
    const { d } = make();
    expect(d.checkAndRecord(0x1234, 77)).toBe(false);
    expect(d.checkAndRecord(0x1234, 77)).toBe(true);
    // Another sender with the same packet id is a different packet.
    expect(d.checkAndRecord(0x9999, 77)).toBe(false);
  });

  it('lets a copy through once the window has passed', () => {
    const { d, advance } = make();
    d.checkAndRecord(1, 5);
    advance(LOOKUP_ONLY_DEDUPE_WINDOW_MS - 1);
    expect(d.checkAndRecord(1, 5)).toBe(true);
    advance(1);
    expect(d.checkAndRecord(1, 5)).toBe(false);
    // ...and that copy starts a new window.
    expect(d.checkAndRecord(1, 5)).toBe(true);
  });

  it('never dedupes a packet without an id', () => {
    const { d } = make();
    for (const id of [null, undefined, 0]) {
      expect(d.checkAndRecord(1, id)).toBe(false);
      expect(d.checkAndRecord(1, id)).toBe(false);
    }
    expect(d.checkAndRecord(null, 5)).toBe(false);
    expect(d.size).toBe(0);
  });

  it('prunes expired entries and caps the map, oldest first', () => {
    const { d, advance } = make(3);
    d.checkAndRecord(1, 1);
    d.checkAndRecord(1, 2);
    d.checkAndRecord(1, 3);
    d.checkAndRecord(1, 4);
    expect(d.size).toBe(3);
    // The oldest was evicted, so it counts as new.
    expect(d.checkAndRecord(1, 1)).toBe(false);
    advance(LOOKUP_ONLY_DEDUPE_WINDOW_MS);
    d.checkAndRecord(2, 1);
    expect(d.size).toBe(1);
  });
});
