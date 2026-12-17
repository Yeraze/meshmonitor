/**
 * @vitest-environment jsdom
 *
 * #6365: Mute and Mark all as Read are a signed-in user's own state. The
 * header's Mute button was already hidden from a guest, but the desktop ⋯ menu
 * and the phone's channel sheet still offered both.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from './renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const guest = { anonymous: true, permissions: { bySource: { [SOURCE_IDS.g2]: { channel_0: { read: true, write: false } } } } };
const route = `/source/${SOURCE_IDS.g2}/channel/0`;

describe('channel actions for a guest', () => {
  it('desktop: the ⋯ menu has no Mute or Mark all as Read', async () => {
    renderChat(route, guest);
    await screen.findByText('Glyfada Beach checking in');
    fireEvent.click(screen.getByRole('button', { name: 'Channel options' }));
    const menu = await screen.findByRole('menu', { name: 'Channel options' });
    expect(within(menu).queryByText('Mute notifications')).toBeNull();
    expect(within(menu).queryByRole('button', { name: /Mark all as Read/ })).toBeNull();
  });

  it('phone: the channel sheet has no Mute or Mark all as Read', async () => {
    renderChat(route, { ...guest, phone: true });
    await screen.findByText('Glyfada Beach checking in');
    fireEvent.click(screen.getByRole('button', { name: 'Channel options' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).queryByText('Mute notifications')).toBeNull();
    expect(within(sheet).queryByRole('button', { name: /Mark all as Read/ })).toBeNull();
  });

  it('a signed-in user keeps both', async () => {
    renderChat(route);
    await screen.findByText('Glyfada Beach checking in');
    fireEvent.click(screen.getByRole('button', { name: 'Channel options' }));
    const menu = await screen.findByRole('menu', { name: 'Channel options' });
    expect(within(menu).getByText('Mute notifications')).toBeInTheDocument();
    expect(within(menu).getByRole('button', { name: /Mark all as Read/ })).toBeInTheDocument();
  });
});
