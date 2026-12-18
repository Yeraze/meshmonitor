/**
 * @vitest-environment jsdom
 *
 * At 768–1023 px the sidebar is a drawer, closed by following a link. Picking
 * a conversation in New conversation closes it too, even when that is the
 * conversation already open, so the URL does not change (#6365 follow-up).
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { RNS } from '../../__fixtures__/reticulum';
import { RNS_URL, renderReticulum } from './renderReticulum';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const sidebar = () => screen.queryByRole('complementary', { name: 'Reticulum node' });

describe('New conversation in the drawer', () => {
  it('picking the conversation already open closes the drawer', async () => {
    renderReticulum(`${RNS_URL}/dm/${RNS.marousi}`, { width: 900 });
    expect(await screen.findByPlaceholderText('Type a message…')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Show sidebar' }));
    const side = await screen.findByRole('complementary', { name: 'Reticulum node' });
    fireEvent.click(await within(side).findByRole('button', { name: 'New conversation' }));
    const sheet = await screen.findByRole('dialog', { name: 'New conversation' });
    fireEvent.change(within(sheet).getByPlaceholderText('Search by name or paste a destination hash'), { target: { value: 'marousi' } });
    fireEvent.click(within(sheet).getByRole('button', { name: /Marousi Sideband/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New conversation' })).toBeNull());
    await waitFor(() => expect(sidebar()).toBeNull());
  });
});
