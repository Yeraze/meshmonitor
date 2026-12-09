/**
 * @vitest-environment jsdom
 *
 * Blocking a Reticulum destination (#6743), as Classic: from a conversation's
 * header or an LXMF delivery destination's details, for a signed-in user who
 * may send here. Block asks first (with "and delete history"); a blocked
 * conversation says so and offers Unblock. The device's settings list the
 * blocked destinations with Unblock. Database only: nothing goes over RNS.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { RNS } from '../../__fixtures__/reticulum';
import { RNS_URL, renderReticulum } from './renderReticulum';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const KIFISIA = `${RNS_URL}/dm/${RNS.kifisia}`;
const read = { read: true, write: false };
let blocked: Array<{ destinationHash: string; blockedAt: number; note: null }> = [];
const calls: string[] = [];
afterEach(() => {
  blocked = [];
  calls.length = 0;
});
const fixtures = {
  'GET /api/sources/:id/reticulum/blocked': () => ({ success: true, data: blocked }),
  'POST /api/sources/:id/reticulum/blocked/:hash': (u: URL) => {
    calls.push(`POST ${u.pathname}`);
    blocked = [...blocked, { destinationHash: u.pathname.split('/').pop()!, blockedAt: Date.now(), note: null }];
    return { success: true };
  },
  'DELETE /api/sources/:id/reticulum/blocked/:hash': (u: URL) => {
    calls.push(`DELETE ${u.pathname}`);
    blocked = blocked.filter((b) => b.destinationHash !== u.pathname.split('/').pop());
    return { success: true };
  },
  'DELETE /api/sources/:id/reticulum/messages/:peer': (u: URL) => {
    calls.push(`DELETE ${u.pathname}`);
    return { success: true, data: { peerHash: RNS.kifisia, deletedCount: 6 } };
  },
};
const loaded = () => screen.findByText('Bringing water either way', {}, { timeout: 8000 });
const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More actions' }));

describe('block a Reticulum destination', () => {
  it('Block from the conversation asks first, then blocks once', async () => {
    renderReticulum(KIFISIA, { fixtures });
    await loaded();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Block' }));
    const sheet = await screen.findByRole('dialog', { name: 'Block Kifisia Sideband?' });
    expect(calls).toEqual([]);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(calls).toEqual([`POST /api/sources/src-rns/reticulum/blocked/${RNS.kifisia}`]));
  });

  it('"and delete history" also deletes the stored messages', async () => {
    renderReticulum(KIFISIA, { fixtures });
    await loaded();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Block' }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('checkbox'));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Block and delete history' }));
    await waitFor(() =>
      expect(calls).toEqual([`POST /api/sources/src-rns/reticulum/blocked/${RNS.kifisia}`, `DELETE /api/sources/src-rns/reticulum/messages/${RNS.kifisia}`]),
    );
  });

  it('blocked but the history not deleted: the sheet says exactly that', async () => {
    renderReticulum(KIFISIA, {
      fixtures: { ...fixtures, 'DELETE /api/sources/:id/reticulum/messages/:peer': () => new Response(JSON.stringify({ success: false, error: 'Database busy' }), { status: 500 }) },
    });
    await loaded();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Block' }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('checkbox'));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Block and delete history' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Blocked, but the stored history could not be deleted.');
  });

  it('a blocked conversation says so and Unblock lifts it', async () => {
    blocked = [{ destinationHash: RNS.kifisia, blockedAt: Date.now() - 60_000, note: null }];
    renderReticulum(KIFISIA, { fixtures });
    await loaded();
    expect(await screen.findByText('This destination is blocked. Its new messages are dropped.')).toBeInTheDocument();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Unblock' }));
    await waitFor(() => expect(calls).toEqual([`DELETE /api/sources/src-rns/reticulum/blocked/${RNS.kifisia}`]));
  });

  it("an LXMF delivery destination's details offer Block; a NomadNet node's do not", async () => {
    renderReticulum(`${RNS_URL}/destinations`, { fixtures });
    const table = await screen.findByRole('table', {}, { timeout: 8000 });
    fireEvent.click(within(table).getByText('Marousi Sideband'));
    fireEvent.click(await screen.findByRole('button', { name: 'Block Marousi Sideband' }));
    expect(await screen.findByRole('dialog', { name: 'Block Marousi Sideband?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(table).getByText('Psychiko NomadNet'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Block Marousi Sideband' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Block Psychiko NomadNet' })).toBeNull();
  });

  it("in a conversation on the phone, the destination's details leave Block to the header", async () => {
    renderReticulum(KIFISIA, { fixtures, phone: true });
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Destination' }));
    const sheet = await screen.findByRole('dialog', { name: 'Kifisia Sideband' });
    expect(within(sheet).getByRole('button', { name: /Copy/ })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Block Kifisia Sideband' })).toBeNull();
  });

  it("the device's settings list the blocked destinations with Unblock", async () => {
    blocked = [{ destinationHash: RNS.marousi, blockedAt: Date.now() - 60_000, note: null }];
    renderReticulum(`${RNS_URL}/settings/blocked`, { fixtures });
    expect(await screen.findByText('Marousi Sideband', {}, { timeout: 8000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unblock Marousi Sideband' }));
    await waitFor(() => expect(calls).toEqual([`DELETE /api/sources/src-rns/reticulum/blocked/${RNS.marousi}`]));
    expect(await screen.findByText('No blocked destinations.')).toBeInTheDocument();
  });

  it("the blocked list shows no error for reads it does not need, but does for a failed Unblock", async () => {
    blocked = [{ destinationHash: RNS.marousi, blockedAt: Date.now() - 60_000, note: null }];
    const forbidden = () => new Response(JSON.stringify({ success: false, error: 'Forbidden' }), { status: 403 });
    renderReticulum(`${RNS_URL}/settings/blocked`, {
      fixtures: {
        ...fixtures,
        // A viewer with messages:read but no nodes:read: the hook's node reads are refused.
        'GET /api/sources/:id/reticulum/destinations': forbidden,
        'DELETE /api/sources/:id/reticulum/blocked/:hash': forbidden,
      },
    });
    const unblock = await screen.findByRole('button', { name: /^Unblock / }, { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(unblock);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('without send rights: no Block, and the list is read-only', async () => {
    blocked = [{ destinationHash: RNS.marousi, blockedAt: Date.now() - 60_000, note: null }];
    const permissions = { bySource: { 'src-rns': { nodes: read, messages: read, connection: read, configuration: read } } };
    renderReticulum(`${RNS_URL}/settings/blocked`, { fixtures, permissions });
    expect(await screen.findByText('Marousi Sideband', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unblock Marousi Sideband' })).toBeDisabled();
  });
});
