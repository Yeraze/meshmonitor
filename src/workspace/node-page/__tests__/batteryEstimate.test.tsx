/**
 * @vitest-environment jsdom
 *
 * A node that reports only its battery voltage gets Classic's estimate on the
 * node page (~NN %, from the voltage and the node's battery chemistry), and
 * Classic's chemistry choice beside it: editable with settings write on any
 * source, read-only otherwise. Opening the page writes nothing.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from '../../chat/__tests__/renderChat';
import { g2, rover } from './nodePageFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const ROVER = 0xa1b2c302;
const poll = {
  ...athensFixture.poll,
  nodes: athensFixture.poll.nodes.map((n) => (n.nodeNum === ROVER ? { ...n, deviceMetrics: { voltage: 3.9 } } : n)),
};
const puts: Array<{ url: string; body: unknown }> = [];
const fixtures = {
  'GET /api/poll': () => poll,
  'GET /api/battery-chemistry': () => ({ success: true, data: {} }),
  'PUT /api/battery-chemistry/:nodeId': (url: URL, init?: RequestInit) => {
    puts.push({ url: url.pathname, body: JSON.parse(String(init?.body)) });
    return { success: true };
  },
};
const read = { read: true, write: false };
const nonGets = () => vi.mocked(fetch).mock.calls.filter(([, i]) => (i?.method ?? 'GET') !== 'GET');

describe('battery estimate on the node page', () => {
  it('a voltage-only node shows the estimate and an editable chemistry for a settings writer', async () => {
    renderChat(rover, { fixtures });
    expect(await screen.findByText('~71%', {}, { timeout: 8000 })).toHaveAttribute('title', 'Estimated from voltage and battery chemistry');
    const select = await screen.findByRole('combobox', { name: 'Battery chemistry' });
    expect(nonGets()).toEqual([]);
    fireEvent.change(select, { target: { value: 'lifepo4' } });
    await waitFor(() => expect(puts).toContainEqual({ url: '/api/battery-chemistry/!a1b2c302', body: { chemistry: 'lifepo4' } }));
  });

  it('without settings write the chemistry is shown, not editable', async () => {
    renderChat(rover, { fixtures, permissions: { bySource: { [SOURCE_IDS.g2]: { nodes: read, channel_0: read, messages: read } } } });
    expect(await screen.findByTestId('battery-chemistry', {}, { timeout: 8000 })).toHaveTextContent('Battery chemistry');
    expect(screen.queryByRole('combobox', { name: 'Battery chemistry' })).toBeNull();
  });

  it('a node that reports its battery level gets no chemistry choice', async () => {
    renderChat(`${g2}/node/!a1b2c301`, { fixtures });
    await screen.findByText('Kifisia Rooftop', {}, { timeout: 8000 });
    await screen.findByText(/88/);
    expect(screen.queryByTestId('battery-chemistry')).toBeNull();
  });
});
