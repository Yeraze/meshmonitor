/**
 * @vitest-environment jsdom
 *
 * #6942: the node page's identity card shows the MAC address, hidden when blank.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { athensFixture } from '../../__fixtures__/athens';
import { renderChat } from '../../chat/__tests__/renderChat';
import { rover } from './nodePageFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const pollWith = (macaddr: string) => ({
  ...athensFixture.poll,
  nodes: athensFixture.poll.nodes.map((n) => (n.nodeNum === 0xa1b2c302 ? { ...n, user: { ...n.user!, macaddr } } : n)),
});

describe('MAC address on the node page', () => {
  it('shows it formatted, with a copy button', async () => {
    renderChat(rover, { fixtures: { 'GET /api/poll': () => pollWith('aabbcc0d0eff') } });
    expect(await screen.findByText('AA:BB:CC:0D:0E:FF', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy to clipboard' })).toBeInTheDocument();
  });

  it('hides an all-zero one', async () => {
    renderChat(rover, { fixtures: { 'GET /api/poll': () => pollWith('000000000000') } });
    await screen.findByText('Node ID', {}, { timeout: 8000 });
    expect(screen.queryByText('MAC Address')).toBeNull();
  });
});
