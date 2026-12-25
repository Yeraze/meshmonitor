/**
 * @vitest-environment jsdom
 *
 * #6942: the Node Details block shows the MAC address with a copy button, and
 * hides it when the node sent none or six zero bytes.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import NodeDetailsBlock from './NodeDetailsBlock';
import { copyTextToClipboard } from '../utils/clipboard';
import type { DeviceInfo } from '../types/device';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../hooks/useServerData', () => ({
  useChannels: () => ({ channels: [] }),
  useDeviceConfig: () => ({ currentNodeId: null }),
}));
vi.mock('../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => ({ nodeHopsCalculation: 'client', distanceUnit: 'km' }),
}));
vi.mock('../contexts/MapContext', () => ({
  useMapContext: () => ({ traceroutes: [] }),
}));
vi.mock('./NodeDetailsBlock.css', () => ({}));

vi.mock('../utils/clipboard', () => ({ copyTextToClipboard: vi.fn().mockResolvedValue(true) }));

const nowS = Math.floor(Date.now() / 1000);
const baseNode: DeviceInfo = {
  nodeNum: 123,
  user: { id: '!0000007b', longName: 'Node', shortName: 'N', role: 'CLIENT' },
  lastHeard: nowS - 60,
};

const withMac = (macaddr: string | null) => ({ ...baseNode, user: { ...baseNode.user!, macaddr } });

describe('NodeDetailsBlock MAC address (#6942)', () => {
  it('shows it formatted and copies that text', async () => {
    render(<NodeDetailsBlock node={withMac('aabbcc0d0eff')} />);
    expect(screen.getByText('AA:BB:CC:0D:0E:FF')).toBeInTheDocument();
    expect(screen.getByText('node_details.mac_address')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'common.copy_to_clipboard' }));
    expect(copyTextToClipboard).toHaveBeenCalledWith('AA:BB:CC:0D:0E:FF');
    expect(await screen.findByRole('button', { name: 'common.copied_to_clipboard' })).toBeInTheDocument();
  });

  it.each([null, '', '000000000000'])('hides a blank MAC (%j)', (mac) => {
    render(<NodeDetailsBlock node={withMac(mac)} />);
    expect(screen.queryByText('node_details.mac_address')).not.toBeInTheDocument();
  });
});
