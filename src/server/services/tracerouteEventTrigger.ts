/**
 * Event-driven Auto Traceroute trigger (#6740).
 *
 * One instance per MeshtasticManager (so per source). The RX path feeds it
 * every decoded packet's hop count; it queues the sender when we hold no route
 * to it, or when its hop count changed on TRACEROUTE_HOP_CHANGE_CONFIRMATIONS
 * packets in a row. The scheduler tick drains the queue before falling back to
 * its normal pick, so this never adds a send: it only decides which node the
 * existing one-per-interval traceroute goes to.
 *
 * Everything here is synchronous and in memory on purpose. `observe` runs on
 * the RX path and must not await or touch the DB. Losing the state on restart
 * only misses a trigger; it can never cause an extra send, because the
 * per-node cooldown is read from the persisted `nodes.lastTracerouteRequest`.
 */
import {
  TRACEROUTE_EVENT_QUEUE_CAP,
  TRACEROUTE_HOP_CHANGE_CONFIRMATIONS,
} from '../../constants/tracerouteEventDriven.js';

export interface TracerouteEventPacket {
  fromNum: number;
  /** Our own node number, or undefined before the radio reported it. */
  localNodeNum: number | undefined;
  /** hopStart - hopLimit for this packet. */
  messageHops: number;
  /** Arrived via MQTT (viaMqtt flag or MQTT transport mechanism). */
  viaMqtt: boolean;
  /** A live reception, not a firmware replay or store-and-forward copy. */
  live: boolean;
  /** The packet is itself a traceroute (TRACEROUTE_APP). */
  isTraceroute: boolean;
}

interface HopState {
  /** Last confirmed packet hop count. */
  baseline: number;
  /** A differing hop count seen on the most recent packets, if any. */
  candidate: number | null;
  /** How many packets in a row showed `candidate`. */
  count: number;
}

export class TracerouteEventTrigger {
  /** nodeNum -> reason, in insertion order (oldest first). */
  private readonly queue = new Map<number, string>();
  private readonly hopState = new Map<number, HopState>();
  private readonly routeKnown = new Set<number>();
  /**
   * False until the known-route set is loaded for this connection. Until then
   * "no route" cannot be told apart from "not loaded yet", so it never queues.
   */
  private routesSeeded = false;

  constructor(private readonly cap: number = TRACEROUTE_EVENT_QUEUE_CAP) {}

  /**
   * Feed one packet. Returns the queue reason when this packet queued its
   * sender, otherwise null. Synchronous; no I/O.
   */
  observe(p: TracerouteEventPacket): string | null {
    if (p.localNodeNum !== undefined && p.fromNum === p.localNodeNum) return null;
    if (p.messageHops <= 0 || p.viaMqtt || !p.live || p.isTraceroute) return null;

    const hopReason = this.trackHops(p.fromNum, p.messageHops);
    if (this.routesSeeded && !this.routeKnown.has(p.fromNum)) {
      return this.addToQueue(p.fromNum, 'queued: no route');
    }
    return hopReason ? this.addToQueue(p.fromNum, hopReason) : null;
  }

  /** Update the hop baseline; returns a reason once a change is confirmed. */
  private trackHops(nodeNum: number, hops: number): string | null {
    const state = this.hopState.get(nodeNum);
    if (!state) {
      this.hopState.set(nodeNum, { baseline: hops, candidate: null, count: 0 });
      return null;
    }
    if (hops === state.baseline) {
      state.candidate = null;
      state.count = 0;
      return null;
    }
    if (state.candidate === hops) {
      state.count += 1;
    } else {
      state.candidate = hops;
      state.count = 1;
    }
    if (state.count < TRACEROUTE_HOP_CHANGE_CONFIRMATIONS) return null;
    const reason = `queued: hops ${state.baseline}→${hops}`;
    state.baseline = hops;
    state.candidate = null;
    state.count = 0;
    return reason;
  }

  private addToQueue(nodeNum: number, reason: string): string {
    // Re-queueing keeps the node's original place (the oldest trigger wins
    // the next tick) but takes the newest reason.
    if (!this.queue.has(nodeNum) && this.queue.size >= this.cap) {
      const oldest = this.queue.keys().next().value;
      if (oldest !== undefined) this.queue.delete(oldest);
    }
    this.queue.set(nodeNum, reason);
    return reason;
  }

  /** Queued node numbers, oldest first. */
  queuedNodeNums(): number[] {
    return [...this.queue.keys()];
  }

  reasonFor(nodeNum: number): string | undefined {
    return this.queue.get(nodeNum);
  }

  remove(nodeNum: number): void {
    this.queue.delete(nodeNum);
  }

  get size(): number {
    return this.queue.size;
  }

  /** A traceroute reply for this node was stored. */
  markRouteKnown(nodeNum: number): void {
    this.routeKnown.add(nodeNum);
  }

  /**
   * Load the known-route set. `replace` (once per connect) drops what was
   * there; otherwise the rows are merged in, so a reply stored while the query
   * ran is not lost.
   */
  seedRouteKnown(nodeNums: Iterable<number>, replace: boolean): void {
    if (replace) this.routeKnown.clear();
    for (const n of nodeNums) this.routeKnown.add(n);
    this.routesSeeded = true;
  }

  /** Forget the known-route set until the next seed (e.g. on disconnect). */
  unseedRoutes(): void {
    this.routeKnown.clear();
    this.routesSeeded = false;
  }

  hasRoute(nodeNum: number): boolean {
    return this.routeKnown.has(nodeNum);
  }

  /** Drop the queue and hop baselines (mode turned off, or disconnect). */
  clear(): void {
    this.queue.clear();
    this.hopState.clear();
  }
}
