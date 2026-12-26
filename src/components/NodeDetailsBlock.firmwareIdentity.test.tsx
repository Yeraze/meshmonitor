/**
 * @vitest-environment jsdom
 *
 * #6950: with no reported version, the Firmware card shows what the node's
 * identity says, and signed traffic gets its own card.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import NodeDetailsBlock from './NodeDetailsBlock';
import { nodeNumFromPublicKey } from '../utils/firmwareIdentity';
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

const nowS = Math.floor(Date.now() / 1000);
const baseNode: DeviceInfo = {
  nodeNum: 123,
  user: { id: '!0000007b', longName: 'Node', shortName: 'N', role: 'CLIENT' },
  lastHeard: nowS - 60,
};

const publicKey = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)));
const show = (extra: Partial<DeviceInfo>, key: string | undefined = publicKey) =>
  render(<NodeDetailsBlock node={{ ...baseNode, ...extra, user: { ...baseNode.user!, publicKey: key } }} />);

describe('NodeDetailsBlock inferred firmware (#6950)', () => {
  it('shows 2.8+ for a key-derived node number', () => {
    show({ nodeNum: nodeNumFromPublicKey(publicKey)! });
    expect(screen.getByText(/^(2\.8\+ \(key-derived node number\)|node_details\.firmware_v28)$/)).toBeInTheDocument();
  });

  it('shows a pre-2.8 identity otherwise', () => {
    show({});
    expect(screen.getByText(/^(Pre-2\.8 identity|node_details\.firmware_pre28)$/)).toBeInTheDocument();
  });

  it('keeps a reported version', () => {
    show({ firmwareVersion: '2.7.15.abc' });
    expect(screen.getByText('2.7.15.abc')).toBeInTheDocument();
    expect(screen.getAllByText('node_details.firmware')).toHaveLength(1);
  });

  it('says nothing without a key', () => {
    show({}, '');
    expect(screen.queryByText('node_details.firmware')).not.toBeInTheDocument();
  });

  it('shows packet signing next to it', () => {
    show({ hasXeddsaSigned: true, lastSignedAt: nowS - 60 });
    expect(screen.getByText(/2\.8\+ \(signs packets\)|node_details\.firmware_signing/)).toBeInTheDocument();
    expect(screen.getByText(/^Verified, last|node_details\.packet_signing_last/)).toBeInTheDocument();
  });
});
