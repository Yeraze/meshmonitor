/**
 * Event-driven Auto Traceroute trigger (#6740): which packets queue a node.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { TracerouteEventTrigger, type TracerouteEventPacket } from './tracerouteEventTrigger.js';
import {
  TRACEROUTE_EVENT_QUEUE_CAP,
  clampTracerouteEventCooldownHours,
} from '../../constants/tracerouteEventDriven.js';

const LOCAL = 0x1000;
const A = 0xa0;
const B = 0xb0;

function pkt(over: Partial<TracerouteEventPacket> = {}): TracerouteEventPacket {
  return {
    fromNum: A,
    localNodeNum: LOCAL,
    messageHops: 2,
    viaMqtt: false,
    live: true,
    isTraceroute: false,
    ...over,
  };
}

describe('TracerouteEventTrigger', () => {
  let trigger: TracerouteEventTrigger;

  beforeEach(() => {
    trigger = new TracerouteEventTrigger();
    trigger.seedRouteKnown([A, B], true);
  });

  describe('no stored route', () => {
    it('queues a node we hold no route to', () => {
      trigger.seedRouteKnown([], true);
      expect(trigger.observe(pkt())).toBe('queued: no route');
      expect(trigger.queuedNodeNums()).toEqual([A]);
    });

    it('does not queue for "no route" before the route set is loaded', () => {
      const fresh = new TracerouteEventTrigger();
      expect(fresh.observe(pkt())).toBeNull();
      expect(fresh.size).toBe(0);
    });

    it('stops queuing once a reply marks the route known', () => {
      trigger.seedRouteKnown([], true);
      trigger.observe(pkt());
      trigger.remove(A);
      trigger.markRouteKnown(A);
      expect(trigger.observe(pkt())).toBeNull();
    });
  });

  describe('skipped packets', () => {
    beforeEach(() => trigger.seedRouteKnown([], true));

    it.each<[string, Partial<TracerouteEventPacket>]>([
      ['own node', { fromNum: LOCAL }],
      ['0 hops', { messageHops: 0 }],
      ['MQTT', { viaMqtt: true }],
      ['firmware replay / not live', { live: false }],
      ['traceroute reply', { isTraceroute: true }],
    ])('does not queue: %s', (_label, over) => {
      expect(trigger.observe(pkt(over))).toBeNull();
      expect(trigger.size).toBe(0);
    });
  });

  describe('hop change', () => {
    it('one odd hop count does not queue; two in a row do', () => {
      expect(trigger.observe(pkt({ messageHops: 2 }))).toBeNull(); // baseline
      expect(trigger.observe(pkt({ messageHops: 4 }))).toBeNull();
      expect(trigger.observe(pkt({ messageHops: 4 }))).toBe('queued: hops 2→4');
      expect(trigger.reasonFor(A)).toBe('queued: hops 2→4');
    });

    it('a return to the baseline resets the count', () => {
      trigger.observe(pkt({ messageHops: 2 }));
      trigger.observe(pkt({ messageHops: 4 }));
      trigger.observe(pkt({ messageHops: 2 }));
      expect(trigger.observe(pkt({ messageHops: 4 }))).toBeNull();
      expect(trigger.size).toBe(0);
    });

    it('two different new counts do not confirm each other', () => {
      trigger.observe(pkt({ messageHops: 2 }));
      trigger.observe(pkt({ messageHops: 3 }));
      expect(trigger.observe(pkt({ messageHops: 4 }))).toBeNull();
    });

    it('the confirmed count becomes the new baseline', () => {
      trigger.observe(pkt({ messageHops: 2 }));
      trigger.observe(pkt({ messageHops: 4 }));
      trigger.observe(pkt({ messageHops: 4 }));
      trigger.remove(A);
      expect(trigger.observe(pkt({ messageHops: 4 }))).toBeNull();
      expect(trigger.size).toBe(0);
    });

    it('tracks each node separately', () => {
      trigger.observe(pkt({ fromNum: A, messageHops: 2 }));
      trigger.observe(pkt({ fromNum: B, messageHops: 1 }));
      trigger.observe(pkt({ fromNum: A, messageHops: 3 }));
      expect(trigger.observe(pkt({ fromNum: B, messageHops: 3 }))).toBeNull();
      expect(trigger.size).toBe(0);
    });
  });

  describe('queue', () => {
    it('dedupes and keeps the first position', () => {
      trigger.seedRouteKnown([], true);
      trigger.observe(pkt({ fromNum: A }));
      trigger.observe(pkt({ fromNum: B }));
      trigger.observe(pkt({ fromNum: A }));
      expect(trigger.queuedNodeNums()).toEqual([A, B]);
    });

    it('drops the oldest entry at the cap', () => {
      const small = new TracerouteEventTrigger(2);
      small.seedRouteKnown([], true);
      small.observe(pkt({ fromNum: 1 }));
      small.observe(pkt({ fromNum: 2 }));
      small.observe(pkt({ fromNum: 3 }));
      expect(small.queuedNodeNums()).toEqual([2, 3]);
    });

    it('defaults to a 256-entry cap', () => {
      expect(TRACEROUTE_EVENT_QUEUE_CAP).toBe(256);
      trigger.seedRouteKnown([], true);
      for (let n = 1; n <= 300; n++) trigger.observe(pkt({ fromNum: n }));
      expect(trigger.size).toBe(256);
      expect(trigger.queuedNodeNums()[0]).toBe(45);
    });

    it('clear() drops the queue and hop baselines', () => {
      trigger.observe(pkt({ messageHops: 2 }));
      trigger.observe(pkt({ messageHops: 4 }));
      trigger.clear();
      // The 4 is a fresh baseline now, not a second confirmation.
      expect(trigger.observe(pkt({ messageHops: 4 }))).toBeNull();
      expect(trigger.size).toBe(0);
    });
  });
});

describe('clampTracerouteEventCooldownHours', () => {
  it.each<[unknown, number]>([
    [undefined, 3],
    [null, 3],
    ['', 3],
    ['abc', 3],
    ['0', 1],
    [0.4, 1],
    ['1', 1],
    ['6', 6],
    [24, 24],
    ['100', 24],
    [-5, 1],
  ])('%p -> %p', (raw, expected) => {
    expect(clampTracerouteEventCooldownHours(raw)).toBe(expected);
  });
});
