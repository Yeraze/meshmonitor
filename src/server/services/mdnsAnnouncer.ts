/**
 * mDNS / DNS-SD announcer for Virtual Nodes (#6010).
 *
 * Announces a Virtual Node's TCP port on the local network so the official
 * apps list it without the user typing a host and port. One responder per
 * process, created on first use; callers hold no handle, only a string key.
 *
 * Contract for callers:
 * - Nothing here throws. A failure is logged once and recorded as
 *   `unavailable`; the Virtual Node itself is unaffected.
 * - Calls are applied in the order they were made, so an announce followed
 *   straight away by a withdraw always ends withdrawn.
 * - An announce that matches what is already on the wire does nothing.
 *
 * Mesh impact: none. This is LAN multicast; nothing goes to a radio, and
 * there is no timer or schedule to reset.
 */
import * as os from 'os';
import { logger } from '../../utils/logger.js';
import { detectDeploymentMethod } from '../utils/deployment.js';
import {
  parseMdnsEnv,
  resolveMdnsProcessDecision,
  type MdnsOffReason,
  type MdnsProcessDecision,
} from '../config/mdnsEnv.js';
import { MAX_DNS_LABEL_BYTES } from '../../utils/virtualNodeMdns.js';

export interface AnnounceRequest {
  /** Stable handle chosen by the caller, e.g. `${sourceId}:meshtastic`. */
  key: string;
  /** DNS-SD service type without underscore or protocol, e.g. `meshtastic`. */
  type: string;
  /** Instance name shown in browsers. */
  name: string;
  port: number;
  txt: Record<string, string>;
  /**
   * Checked when the request reaches the front of the queue, not when it is
   * made. False there means the listener went away while the request waited:
   * the record is withdrawn instead, so a late announce can never outlive
   * the port it points at.
   */
  stillValid?: () => boolean;
}

export type MdnsStateReason = MdnsOffReason | 'not-announced' | 'error';

export interface MdnsState {
  state: 'announced' | 'off' | 'unavailable';
  reason?: MdnsStateReason;
  /** The name on the wire. Differs from the requested one after a conflict. */
  serviceName?: string;
}

/** The slice of a ciao service the announcer uses. */
export interface MdnsServiceLike {
  advertise(): Promise<void>;
  end(): Promise<void>;
  destroy(): Promise<void>;
  updateTxt(txt: Record<string, string>): void;
  on(event: 'name-change', listener: (name: string) => void): unknown;
}

/** The slice of a ciao responder the announcer uses. */
export interface MdnsResponderLike {
  createService(options: {
    name: string;
    type: string;
    port: number;
    txt: Record<string, string>;
    hostname?: string;
  }): MdnsServiceLike;
  shutdown(): Promise<void>;
}

export type MdnsResponderFactory = (options: { interfaceName?: string }) => Promise<MdnsResponderLike>;

export interface MdnsAnnouncerOptions {
  /** Whether this process announces at all. Defaults to MDNS_ANNOUNCE + deployment detection. */
  decision?: MdnsProcessDecision;
  interfaceName?: string;
  responderFactory?: MdnsResponderFactory;
  hostname?: string;
  /** Upper bound on one advertise/goodbye round, so a dead network cannot stall a caller. */
  operationTimeoutMs?: number;
}

interface Entry {
  request: AnnounceRequest;
  service: MdnsServiceLike;
  serviceName: string;
}

const DEFAULT_OPERATION_TIMEOUT_MS = 10_000;

async function defaultResponderFactory(options: { interfaceName?: string }): Promise<MdnsResponderLike> {
  // Loaded on first announce, not at boot: a process that never announces
  // (Docker's default) never opens the multicast socket or pays the import.
  const mod = await import('@homebridge/ciao');
  // CommonJS package: the named export is present under tsx/Vitest, and only
  // `default` is guaranteed under Node's own ESM loader.
  const getResponder = mod.getResponder ?? mod.default.getResponder;
  const responder = getResponder(options.interfaceName ? { interface: options.interfaceName } : undefined);
  return responder as unknown as MdnsResponderLike;
}

/**
 * A `.local` host name of our own. Announcing under the machine's real name
 * would collide with Avahi or mDNSResponder when one already owns it.
 */
export function buildResponderHostname(machineName: string = os.hostname()): string {
  const cleaned = machineName
    .split('.')[0]
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `meshmonitor-${cleaned || 'host'}`.slice(0, MAX_DNS_LABEL_BYTES).replace(/-+$/, '');
}

function sameTxt(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a);
  return ak.length === Object.keys(b).length && ak.every((k) => a[k] === b[k]);
}

export class MdnsAnnouncer {
  private readonly options: MdnsAnnouncerOptions;
  private decision: MdnsProcessDecision | null;
  private env: ReturnType<typeof parseMdnsEnv> | null = null;
  private responder: MdnsResponderLike | null = null;
  private readonly entries = new Map<string, Entry>();
  private readonly failed = new Set<string>();
  /** Serialises every operation; see the ordering contract in the file header. */
  private queue: Promise<void> = Promise.resolve();
  private loggedOffReason = false;

  constructor(options: MdnsAnnouncerOptions = {}) {
    this.options = options;
    this.decision = options.decision ?? null;
  }

  /** Whether this process announces, and if not, why. Resolved once. */
  getProcessDecision(): MdnsProcessDecision {
    if (!this.decision) {
      this.decision = resolveMdnsProcessDecision(this.getEnv().mode, detectDeploymentMethod());
    }
    return this.decision;
  }

  /** MDNS_* env vars, read once. */
  private getEnv(): ReturnType<typeof parseMdnsEnv> {
    this.env ??= parseMdnsEnv(process.env);
    return this.env;
  }

  announce(request: AnnounceRequest): Promise<void> {
    return this.enqueue(() => this.doAnnounce(request));
  }

  withdraw(key: string): Promise<void> {
    return this.enqueue(() => this.doWithdraw(key));
  }

  /** Withdraw everything and release the socket. Called on shutdown. */
  withdrawAll(): Promise<void> {
    return this.enqueue(async () => {
      for (const key of [...this.entries.keys()]) {
        await this.doWithdraw(key);
      }
      this.failed.clear();
      const responder = this.responder;
      this.responder = null;
      if (responder) {
        try {
          await this.bounded(responder.shutdown(), 'shutdown');
        } catch (error) {
          logger.debug('mDNS: responder shutdown failed:', error);
        }
      }
    });
  }

  getState(key: string): MdnsState {
    const entry = this.entries.get(key);
    if (entry) return { state: 'announced', serviceName: entry.serviceName };
    const decision = this.getProcessDecision();
    if (!decision.enabled) return { state: 'off', reason: decision.reason };
    if (this.failed.has(key)) return { state: 'unavailable', reason: 'error' };
    return { state: 'off', reason: 'not-announced' };
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.queue.then(operation).catch((error) => {
      logger.warn('mDNS: unexpected announcer error:', error);
    });
    this.queue = run;
    return run;
  }

  private bounded<T>(work: Promise<T>, label: string): Promise<T> {
    const ms = this.options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS;
    let timer: NodeJS.Timeout;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`mDNS ${label} timed out after ${ms} ms`)), ms);
      timer.unref?.();
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }

  private async doAnnounce(request: AnnounceRequest): Promise<void> {
    if (request.stillValid && !request.stillValid()) {
      await this.doWithdraw(request.key);
      return;
    }
    const decision = this.getProcessDecision();
    if (!decision.enabled) {
      if (!this.loggedOffReason) {
        this.loggedOffReason = true;
        if (decision.reason === 'container') {
          logger.info(
            'mDNS: not announcing Virtual Nodes: running in a container, where announcements would not reach the LAN. ' +
              'With host or macvlan networking set MDNS_ANNOUNCE=true; with bridge networking announce from the host instead.',
          );
        } else {
          logger.info('mDNS: not announcing Virtual Nodes (MDNS_ANNOUNCE=false).');
        }
      }
      return;
    }

    const existing = this.entries.get(request.key);
    if (existing) {
      const { request: current } = existing;
      const sameService =
        current.type === request.type && current.name === request.name && current.port === request.port;
      if (sameService && sameTxt(current.txt, request.txt)) return;
      if (sameService) {
        try {
          existing.service.updateTxt({ ...request.txt });
          existing.request = { ...request, txt: { ...request.txt } };
          return;
        } catch (error) {
          logger.debug(`mDNS: TXT update failed for "${request.name}", re-announcing:`, error);
        }
      }
      await this.doWithdraw(request.key);
    }

    let service: MdnsServiceLike | null = null;
    try {
      if (!this.responder) {
        const factory = this.options.responderFactory ?? defaultResponderFactory;
        const interfaceName = this.options.interfaceName ?? this.getEnv().interfaceName;
        this.responder = await factory({ interfaceName });
      }
      service = this.responder.createService({
        name: request.name,
        type: request.type,
        port: request.port,
        txt: { ...request.txt },
        hostname: this.options.hostname ?? buildResponderHostname(),
      });
      const entry: Entry = {
        request: { ...request, txt: { ...request.txt } },
        service,
        serviceName: request.name,
      };
      // Another device already using the name makes the responder pick a new one.
      service.on('name-change', (name) => {
        entry.serviceName = name;
        logger.info(`mDNS: "${request.name}" was taken on this network; announcing as "${name}"`);
      });
      await this.bounded(service.advertise(), 'announce');
      this.entries.set(request.key, entry);
      this.failed.delete(request.key);
      logger.info(`mDNS: announcing "${entry.serviceName}" (_${request.type}._tcp, port ${request.port})`);
    } catch (error) {
      this.failed.add(request.key);
      logger.warn(
        `mDNS: could not announce "${request.name}" on port ${request.port}; apps will need the address typed in:`,
        error,
      );
      if (service) {
        try {
          await this.bounded(service.destroy(), 'cleanup');
        } catch {
          // Already failing; nothing more to release.
        }
      }
    }
  }

  private async doWithdraw(key: string): Promise<void> {
    this.failed.delete(key);
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    try {
      // end() sends the goodbye; destroy() then frees the service's listeners.
      await this.bounded(entry.service.end(), 'goodbye');
      await this.bounded(entry.service.destroy(), 'cleanup');
      logger.info(`mDNS: stopped announcing "${entry.serviceName}"`);
    } catch (error) {
      logger.debug(`mDNS: withdrawing "${entry.serviceName}" failed:`, error);
    }
  }
}

/** Process-wide announcer. */
export const mdnsAnnouncer = new MdnsAnnouncer();
