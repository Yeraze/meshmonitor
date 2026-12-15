/**
 * @vitest-environment jsdom
 *
 * A signed-out viewer of a public instance gets times floored to the hour from
 * the server, so the node page and the map peek say "within the last hour"
 * instead of a misleading "N minutes ago", as Classic's node details and popups
 * do. Signed-in viewers, and public instances with rounding off, keep minutes.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from '../../chat/__tests__/renderChat';
import { g2, rover } from './nodePageFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const read = { read: true, write: false };
const permissions = {
  bySource: { [SOURCE_IDS.g2]: { nodes: read, dashboard: read, messages: read, channel_0: { ...read, viewOnMap: true } } },
};
const anonPublic = { anonymous: true, permissions, publicInstance: {} };
const header = () => screen.findByText(/^heard /, {}, { timeout: 5000 });

describe('coarse times for signed-out viewers on the node page and map peek', () => {
  it('heard time is "within the last hour" for a signed-out viewer of a public instance', async () => {
    renderChat(rover, anonPublic);
    expect(await header()).toHaveTextContent('heard within the last hour');
    expect(screen.queryByText(/10 minutes ago/)).toBeNull();
  });

  it('a signed-in viewer still sees minutes on a public instance', async () => {
    renderChat(rover, { publicInstance: {} });
    expect(await header()).toHaveTextContent('heard 10 minutes ago');
  });

  it('public mode with rounding off shows minutes', async () => {
    renderChat(rover, { ...anonPublic, publicInstance: { roundTimestamps: false } });
    expect(await header()).toHaveTextContent('heard 10 minutes ago');
  });

  it('times over an hour are unchanged', async () => {
    renderChat(`${g2}/node/!a1b2c305`, anonPublic);
    expect(await header()).toHaveTextContent('heard 1 hour ago');
  });

  it('the position time is coarse too', async () => {
    renderChat(`${rover}/position`, anonPublic);
    await header();
    expect(await screen.findAllByText('within the last hour')).not.toHaveLength(0);
    expect(screen.queryByText(/\d+ minutes? ago/)).toBeNull();
  });

  it('first heard is coarse on the overview and admin tabs', async () => {
    const poll = {
      ...athensFixture.poll,
      nodes: athensFixture.poll.nodes.map((n) => (n.nodeNum === 0xa1b2c302 ? { ...n, firstHeard: Math.floor(Date.now() / 1000) - 1200 } : n)),
    };
    const fixtures = { 'GET /api/poll': () => poll };
    const { unmount } = renderChat(rover, { ...anonPublic, fixtures });
    const overview = (await screen.findByText('First Heard', {}, { timeout: 5000 })).parentElement!;
    expect(overview).toHaveTextContent('within the last hour');
    unmount();
    cleanup();
    renderChat(`${rover}/admin`, { ...anonPublic, fixtures });
    const admin = (await screen.findByText('First Heard', {}, { timeout: 5000 })).parentElement!;
    expect(admin).toHaveTextContent('within the last hour');
  });

  it('a coarsened override position is not labelled Exact', async () => {
    const poll = {
      ...athensFixture.poll,
      nodes: athensFixture.poll.nodes.map((n) => (n.nodeNum === 0xa1b2c302 ? { ...n, positionIsOverride: true } : n)),
    };
    renderChat(`${rover}/position`, { ...anonPublic, fixtures: { 'GET /api/poll': () => poll } });
    await header();
    expect(await screen.findAllByText('Override')).not.toHaveLength(0);
    expect(screen.queryByText('Exact')).toBeNull();
  });

  it('the map peek is coarse', async () => {
    renderChat(`${g2}/map`, { ...anonPublic, phone: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Node list' }, { timeout: 5000 }));
    const list = await screen.findByRole('list', { name: 'On the map' });
    fireEvent.click(await within(list).findByRole('button', { name: /Athens Rover/ }));
    const peek = await screen.findByRole('dialog', { name: 'Athens Rover' });
    expect(peek).toHaveTextContent('heard within the last hour');
  });
});
