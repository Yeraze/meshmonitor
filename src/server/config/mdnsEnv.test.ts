import { describe, it, expect, vi } from 'vitest';
import { parseMdnsEnv, resolveMdnsProcessDecision } from './mdnsEnv.js';

describe('parseMdnsEnv', () => {
  it('defaults to auto on every interface', () => {
    expect(parseMdnsEnv({})).toEqual({ mode: 'auto', modeProvided: false, interfaceName: undefined });
  });

  it.each([
    ['true', 'on'], ['1', 'on'], ['YES', 'on'], ['on', 'on'],
    ['false', 'off'], ['0', 'off'], ['no', 'off'], ['Off', 'off'],
    ['auto', 'auto'], [' AUTO ', 'auto'],
  ])('MDNS_ANNOUNCE=%s -> %s', (raw, mode) => {
    const warn = vi.fn();
    expect(parseMdnsEnv({ MDNS_ANNOUNCE: raw }, warn).mode).toBe(mode);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns on an unknown value and uses auto', () => {
    const warn = vi.fn();
    expect(parseMdnsEnv({ MDNS_ANNOUNCE: 'maybe' }, warn).mode).toBe('auto');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('takes MDNS_INTERFACE and ignores BIND_ADDRESS, which pins only the web UI', () => {
    expect(parseMdnsEnv({ BIND_ADDRESS: '127.0.0.1' }).interfaceName).toBeUndefined();
    expect(parseMdnsEnv({ BIND_ADDRESS: '192.168.1.5', MDNS_INTERFACE: 'eth1' }).interfaceName).toBe('eth1');
  });
});

describe('resolveMdnsProcessDecision', () => {
  it.each([
    ['auto', 'manual', { enabled: true }],
    ['auto', 'lxc', { enabled: true }],
    ['auto', 'docker', { enabled: false, reason: 'container' }],
    ['auto', 'kubernetes', { enabled: false, reason: 'container' }],
    ['on', 'docker', { enabled: true }],
    ['on', 'kubernetes', { enabled: true }],
    ['off', 'manual', { enabled: false, reason: 'process-disabled' }],
    ['off', 'lxc', { enabled: false, reason: 'process-disabled' }],
  ] as const)('%s in %s', (mode, deployment, expected) => {
    expect(resolveMdnsProcessDecision(mode, deployment)).toEqual(expected);
  });
});
