/**
 * @vitest-environment jsdom
 *
 * #6365: switching the settings target checked only the remote node's save
 * queue, so an unsaved channel draft (the channel edit page keeps its own) was
 * dropped without asking. The picker now asks with that draft too.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { clearRemote } from '../remote/remoteTargetStore';
import { g2, realUrl, renderSettings } from './renderSettings';
import { remoteFixtures } from './remoteFixtures';
import { boardChannels, pollWith } from './categoryFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

beforeEach(() => clearRemote(SOURCE_IDS.g2));
afterEach(() => vi.restoreAllMocks());

const T = { timeout: 10_000 };

describe('remote target switch with a channel draft', () => {
  it('asks first; Keep editing keeps the draft and the target', async () => {
    const remote = remoteFixtures();
    const poll = remote['GET /api/poll'];
    // The remote nodes, and the board's channels.
    renderSettings(`${g2}/settings/channels/2`, {
      fixtures: { ...remote, 'GET /api/poll': (u, i) => ({ ...(poll(u, i) as object), ...(pollWith(boardChannels)['GET /api/poll']() as object) , nodes: (poll(u, i) as { nodes: unknown[] }).nodes }) },
    });
    const name = await screen.findByLabelText('Channel Name', {}, T);
    await waitFor(() => expect(name).toHaveValue('Athens Ops'), T);
    fireEvent.change(name, { target: { value: 'Athens Ops 2' } });
    fireEvent.click(await screen.findByRole('button', { name: /Configuring/ }, T));
    const picker = await screen.findByRole('dialog', { name: 'Configuring' }, T);
    fireEvent.click(within(picker).getByRole('button', { name: /Hilltop Relay/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' }, T);
    expect(sheet).toHaveTextContent('Channel Name');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(realUrl()).toBe(`${g2}/settings/channels/2`);
    expect(screen.getByLabelText('Channel Name')).toHaveValue('Athens Ops 2');
  }, 30_000);
});
