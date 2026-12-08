/**
 * @vitest-environment jsdom
 *
 * The settings list marks each category with queued radio edits with a dot
 * ("Unsaved changes"), and a group row whose queued child is not listed under
 * it. The desktop sidebar is drawn by the shell outside the frame that owns the
 * queue, so the frame publishes its queued category ids to a store the list
 * reads. A remote node's list shows no dots for this radio's queue.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { clearRemote } from '../remote/remoteTargetStore';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { g2, renderSettings } from './renderSettings';
import { remoteFixtures } from './remoteFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

beforeEach(() => clearRemote(SOURCE_IDS.g2));

const T = { timeout: 10_000 };
const sidebar = () => screen.getByRole('navigation', { name: 'Settings' });
const row = (name: RegExp) => within(sidebar()).getByRole('link', { name });
const dotIn = (el: HTMLElement) => within(el).queryByRole('img', { name: 'Unsaved changes' });
const bar = () => screen.findByRole('region', { name: 'Unsaved radio changes' }, T);

async function editHops() {
  const hops = await screen.findByLabelText('Hop Limit', {}, T);
  await waitFor(() => expect(hops).toHaveValue(3));
  fireEvent.change(hops, { target: { value: '5' } });
  await bar();
}

describe('unsaved-change dots in the settings list', () => {
  it('a queued category shows a dot in the sidebar', async () => {
    renderSettings(`${g2}/settings/lora`);
    await editHops();
    await waitFor(() => expect(dotIn(row(/^LoRa/))).not.toBeNull());
    expect(dotIn(row(/^Node Identity/))).toBeNull();
  });

  it('the dot goes after Discard', async () => {
    renderSettings(`${g2}/settings/lora`);
    await editHops();
    await waitFor(() => expect(dotIn(row(/^LoRa/))).not.toBeNull());
    fireEvent.click(within(await bar()).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(within(sidebar()).queryByRole('img', { name: 'Unsaved changes' })).toBeNull());
  });

  it('a collapsed group with a queued child shows the dot', async () => {
    renderSettings(`${g2}/settings/device/position`);
    const interval = await screen.findByLabelText('Position Broadcast Interval (seconds)', {}, T);
    fireEvent.change(interval, { target: { value: '1200' } });
    await bar();
    // Open: the child is listed under Device and carries the dot itself.
    await waitFor(() => expect(dotIn(row(/^Position/))).not.toBeNull());
    expect(dotIn(row(/^Device/))).toBeNull();
    fireEvent.click(row(/^LoRa/));
    await screen.findByLabelText('Hop Limit', {}, T);
    // Collapsed: the group row carries it.
    await waitFor(() => expect(dotIn(row(/^Device/))).not.toBeNull());
  });

  it('a remote node shows no dots for this radio', async () => {
    renderSettings(`${g2}/settings/device/position`, { fixtures: remoteFixtures() });
    fireEvent.change(await screen.findByLabelText('Position Broadcast Interval (seconds)', {}, T), { target: { value: '1200' } });
    await waitFor(() => expect(dotIn(row(/^Position/))).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /Configuring/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Configuring' }, T);
    fireEvent.change(within(sheet).getByPlaceholderText('Search for a node...'), { target: { value: 'psy' } });
    fireEvent.click(await within(sheet).findByRole('button', { name: /Psychiko Base/ }, T));
    // The list is now the node's (REMOTE ONLY), with this radio's queue kept underneath.
    await screen.findByText('Remote only', {}, T);
    expect(within(sidebar()).queryByRole('img', { name: 'Unsaved changes' })).toBeNull();
  });
});
