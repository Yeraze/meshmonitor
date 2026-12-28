/**
 * @vitest-environment jsdom
 *
 * Tests for NetworkConfigSection's bridged-node notice.
 *
 * Every setting in the Network section (WiFi, Ethernet, NTP, syslog, static IP)
 * is inert on a bridged node — a serial/BLE radio fronted by a TCP proxy with no
 * native IP hardware — so we surface an informational notice when isBridged.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

vi.mock('../../hooks/useSaveBar', () => ({
  useSaveBar: () => {},
}));

import NetworkConfigSection from './NetworkConfigSection';

const baseProps = {
  wifiEnabled: false,
  setWifiEnabled: vi.fn(),
  wifiSsid: '',
  setWifiSsid: vi.fn(),
  wifiPsk: '',
  setWifiPsk: vi.fn(),
  ntpServer: '',
  setNtpServer: vi.fn(),
  rsyslogServer: '',
  webAllowedOrigin: '',
  setWebAllowedOrigin: vi.fn(),
  setRsyslogServer: vi.fn(),
  addressMode: 0,
  setAddressMode: vi.fn(),
  enabledProtocols: 0,
  setEnabledProtocols: vi.fn(),
  ipv4Address: '',
  setIpv4Address: vi.fn(),
  ipv4Gateway: '',
  setIpv4Gateway: vi.fn(),
  ipv4Subnet: '',
  setIpv4Subnet: vi.fn(),
  ipv4Dns: '',
  setIpv4Dns: vi.fn(),
  isSaving: false,
  onSave: vi.fn(async () => {}),
};

beforeEach(() => vi.clearAllMocks());

describe('NetworkConfigSection — bridged-node inert notice', () => {
  it('renders the inert notice when isBridged is true', () => {
    render(<NetworkConfigSection {...baseProps} isBridged={true} />);
    expect(screen.getByTestId('network-bridged-note')).toBeInTheDocument();
  });

  it('does not render the notice when isBridged is false', () => {
    render(<NetworkConfigSection {...baseProps} isBridged={false} />);
    expect(screen.queryByTestId('network-bridged-note')).toBeNull();
  });

  it('does not render the notice when isBridged is omitted', () => {
    render(<NetworkConfigSection {...baseProps} />);
    expect(screen.queryByTestId('network-bridged-note')).toBeNull();
  });
});

describe('NetworkConfigSection — UDP broadcast', () => {
  it('renders unchecked when the UDP_BROADCAST bit (0x0001) is not set', () => {
    const { container } = render(<NetworkConfigSection {...baseProps} enabledProtocols={0} />);
    expect(container.querySelector('#udpBroadcastEnabled')).not.toBeChecked();
  });

  it('renders checked when the UDP_BROADCAST bit is set', () => {
    const { container } = render(<NetworkConfigSection {...baseProps} enabledProtocols={1} />);
    expect(container.querySelector('#udpBroadcastEnabled')).toBeChecked();
  });

  it('preserves other bits when toggling the UDP_BROADCAST bit on', () => {
    const setEnabledProtocols = vi.fn();
    const { container } = render(<NetworkConfigSection {...baseProps} enabledProtocols={0x0100} setEnabledProtocols={setEnabledProtocols} />);
    container.querySelector<HTMLInputElement>('#udpBroadcastEnabled')!.click();
    expect(setEnabledProtocols).toHaveBeenCalledWith(0x0101);
  });

  it('preserves other bits when toggling the UDP_BROADCAST bit off', () => {
    const setEnabledProtocols = vi.fn();
    const { container } = render(<NetworkConfigSection {...baseProps} enabledProtocols={0x0101} setEnabledProtocols={setEnabledProtocols} />);
    container.querySelector<HTMLInputElement>('#udpBroadcastEnabled')!.click();
    expect(setEnabledProtocols).toHaveBeenCalledWith(0x0100);
  });
});
