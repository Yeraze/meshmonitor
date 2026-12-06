// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', async () => (await import('../test/mockI18n')).createReactI18nextMock());

const getVirtualNodeStatus = vi.fn();
const get = vi.fn();
vi.mock('../services/api', () => ({
  default: {
    getVirtualNodeStatus: (...args: unknown[]) => getVirtualNodeStatus(...args),
    get: (...args: unknown[]) => get(...args),
  },
}));

import VirtualNodeDiscoveryPanel from './VirtualNodeDiscoveryPanel';

describe('VirtualNodeDiscoveryPanel', () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getVirtualNodeStatus.mockReset();
    get.mockReset();
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
  });

  it('hides itself once the server reports the Virtual Node announced', async () => {
    getVirtualNodeStatus.mockResolvedValue({ sources: [{ sourceId: 's1', mdns: { state: 'announced' } }] });
    get.mockResolvedValue({ nodeId: '!a1b2c3d4' });
    render(<VirtualNodeDiscoveryPanel sourceId="s1" sourceName="Home Base" vnPort="4404" />);
    await waitFor(() => expect(screen.queryByTestId('vn-discovery-panel')).toBeNull());
  });

  it('opens in a container and copies a command with the host port and node id', async () => {
    getVirtualNodeStatus.mockResolvedValue({
      sources: [{ sourceId: 's1', mdns: { state: 'off', reason: 'container' } }],
    });
    get.mockResolvedValue({ nodeId: '!A1B2C3D4' });
    render(<VirtualNodeDiscoveryPanel sourceId="s1" sourceName="Home Base" vnPort="4404" />);

    await waitFor(() => expect(screen.getByTestId('vn-discovery-panel')).toHaveAttribute('open'));
    expect(get).toHaveBeenCalledWith('/api/sources/s1/status');

    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '4405' } });
    fireEvent.click(screen.getByText('Copy install command'));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const cmd = writeText.mock.calls[0][0] as string;
    expect(cmd).toContain('/etc/avahi/services/meshmonitor-home-base-4405.service');
    expect(cmd).toContain('<name>Home Base (MM Virtual Node)</name>');
    expect(cmd).toContain('<port>4405</port>');
    expect(cmd).toContain('<txt-record>id=!a1b2c3d4</txt-record>');
  });

  it('shows collapsed for an unsaved source and fetches nothing', () => {
    render(<VirtualNodeDiscoveryPanel sourceId={null} sourceName="New" vnPort="4404" />);
    expect(screen.getByTestId('vn-discovery-panel')).not.toHaveAttribute('open');
    expect(getVirtualNodeStatus).not.toHaveBeenCalled();
  });

  it('disables the buttons for an invalid host port', () => {
    render(<VirtualNodeDiscoveryPanel sourceId={null} sourceName="New" vnPort="" />);
    expect(screen.getByText('Download file').closest('button')).toBeDisabled();
    expect(screen.getByText('Copy install command').closest('button')).toBeDisabled();
  });
});
