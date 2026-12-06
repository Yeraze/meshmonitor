/**
 * MDNS_ANNOUNCE / MDNS_INTERFACE parsing (#6010).
 *
 * Dependency-free, like virtualNodeEnv.ts, so the announcer, environment.ts
 * and tests can all share it.
 */
import type { DeploymentMethod } from '../utils/deployment.js';

export type MdnsAnnounceMode = 'auto' | 'on' | 'off';

export interface MdnsEnvConfig {
  mode: MdnsAnnounceMode;
  modeProvided: boolean;
  /** Interface name or address to announce on; undefined = every interface. */
  interfaceName: string | undefined;
}

export function parseMdnsEnv(env: NodeJS.ProcessEnv, warn: (msg: string) => void = () => {}): MdnsEnvConfig {
  const raw = (env.MDNS_ANNOUNCE ?? '').trim().toLowerCase();
  const modeProvided = raw.length > 0;
  let mode: MdnsAnnounceMode = 'auto';
  if (['true', '1', 'yes', 'on'].includes(raw)) {
    mode = 'on';
  } else if (['false', '0', 'no', 'off'].includes(raw)) {
    mode = 'off';
  } else if (modeProvided && raw !== 'auto') {
    warn(`⚠️  Invalid MDNS_ANNOUNCE value: "${env.MDNS_ANNOUNCE}". Expected auto, true or false. Using auto.`);
  }
  // Deliberately not BIND_ADDRESS: that pins the web UI only, and the Virtual
  // Node listens on every interface. Following it would announce on loopback
  // for 127.0.0.1, or on no interface at all for 0.0.0.0.
  const interfaceName = env.MDNS_INTERFACE?.trim() || undefined;
  return { mode, modeProvided, interfaceName };
}

/** Why announcing is off for the whole process. */
export type MdnsOffReason = 'process-disabled' | 'container';

export interface MdnsProcessDecision {
  enabled: boolean;
  reason?: MdnsOffReason;
}

/**
 * `auto` announces everywhere except inside Docker and Kubernetes. There the
 * server usually sits on a bridge network and would announce an address
 * nobody on the LAN can reach; host-network and macvlan installs opt in with
 * MDNS_ANNOUNCE=true.
 */
export function resolveMdnsProcessDecision(mode: MdnsAnnounceMode, deployment: DeploymentMethod): MdnsProcessDecision {
  if (mode === 'on') return { enabled: true };
  if (mode === 'off') return { enabled: false, reason: 'process-disabled' };
  if (deployment === 'docker' || deployment === 'kubernetes') return { enabled: false, reason: 'container' };
  return { enabled: true };
}
