/**
 * @vitest-environment jsdom
 *
 * An LXMF conversation's header offers Classic's two ways out (#6741) to a
 * signed-in user who may send here: Remove from list (keeps the messages) and
 * Delete history (for every user of this source). Each asks first; Enter does
 * not confirm. Done, it returns to the device's home. Database only: nothing
 * goes over RNS or LXMF. Without send rights there is no menu.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { RNS } from '../../__fixtures__/reticulum';
import { RNS_URL, renderReticulum } from './renderReticulum';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const KIFISIA = `${RNS_URL}/dm/${RNS.kifisia}`;
const read = { read: true, write: false };
const calls: string[] = [];
const fixtures = (failHide = false) => ({
  'DELETE /api/sources/:id/reticulum/messages/:peer': (u: URL) => {
    calls.push(`DELETE ${u.pathname}`);
    return { success: true, data: { peerHash: RNS.kifisia, deletedCount: 6 } };
  },
  'POST /api/sources/:id/reticulum/conversations/:peer/hide': (u: URL) => {
    calls.push(`POST ${u.pathname}`);
    return failHide ? new Response(JSON.stringify({ success: false, error: 'Database busy' }), { status: 500 }) : { success: true };
  },
});
const loaded = () => screen.findByText('Bringing water either way', {}, { timeout: 8000 });
const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Remove conversation' }));

describe('remove or delete an LXMF conversation', () => {
  it('Remove from list asks, hides it once and returns home', async () => {
    calls.length = 0;
    renderReticulum(KIFISIA, { fixtures: fixtures() });
    await loaded();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from list' }));
    const sheet = await screen.findByRole('dialog', { name: /Remove conversation with Kifisia Sideband\?/ });
    expect(calls).toEqual([]);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Remove from list' }));
    await waitFor(() => expect(calls).toEqual([`POST /api/sources/src-rns/reticulum/conversations/${RNS.kifisia}/hide`]));
    await waitFor(() => expect(screen.queryByText('Bringing water either way')).toBeNull());
  });

  it('Delete history names the count, is a danger action, and deletes once', async () => {
    calls.length = 0;
    renderReticulum(KIFISIA, { fixtures: fixtures() });
    await loaded();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete history (6)' }));
    const sheet = await screen.findByRole('dialog', { name: /Remove conversation with Kifisia Sideband\?/ });
    expect(within(sheet).getByText(/permanently deletes 6 messages with Kifisia Sideband/)).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete history (6)' }));
    await waitFor(() => expect(calls).toEqual([`DELETE /api/sources/src-rns/reticulum/messages/${RNS.kifisia}`]));
  });

  it('a failure keeps the sheet open with an error', async () => {
    calls.length = 0;
    renderReticulum(KIFISIA, { fixtures: fixtures(true) });
    await loaded();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from list' }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Remove from list' }));
    expect(await within(sheet).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('a viewer who may not send here gets no menu', async () => {
    renderReticulum(KIFISIA, { fixtures: fixtures(), permissions: { bySource: { 'src-rns': { nodes: read, messages: read, connection: read } } } });
    await loaded();
    expect(screen.queryByRole('button', { name: 'Remove conversation' })).toBeNull();
  });
});
