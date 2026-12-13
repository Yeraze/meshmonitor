/**
 * @vitest-environment jsdom
 *
 * New conversation (#6710): a + in the LXMF MESSAGES heading opens Classic's picker:
 * LXMF delivery destinations matched by name or hash (at most 20), and a pasted 32-character hash
 * even when this source never heard it. Picking opens the thread; nothing is sent.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { RNS_URL, renderReticulum, rnsRequests } from './renderReticulum';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const UNHEARD = '226a05c1b2d3e4f5a6b7c8d9e0f1dd05';
const sidebar = () => screen.findByRole('complementary', { name: 'Reticulum node' }, { timeout: 8000 });
const openPicker = async () => {
  fireEvent.click(await within(await sidebar()).findByRole('button', { name: 'New conversation' }));
  return screen.findByRole('dialog', { name: 'New conversation' });
};
const search = (sheet: HTMLElement) => within(sheet).getByPlaceholderText('Search by name or paste a destination hash');

describe('New conversation', () => {
  it('matches LXMF delivery destinations by name, and picking one opens its thread with nothing sent', async () => {
    const { log } = renderReticulum(RNS_URL);
    const sheet = await openPicker();
    fireEvent.change(search(sheet), { target: { value: 'sideband' } });
    expect(within(sheet).getByRole('button', { name: /Kifisia Sideband/ })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /Marousi Sideband/ })).toBeInTheDocument();
    fireEvent.change(search(sheet), { target: { value: 'glyfada' } });
    // A propagation node is not a conversation.
    expect(within(sheet).queryByRole('button', { name: /Glyfada Propagation/ })).toBeNull();
    fireEvent.change(search(sheet), { target: { value: 'marousi' } });
    fireEvent.click(within(sheet).getByRole('button', { name: /Marousi Sideband/ }));
    expect(await screen.findByPlaceholderText('Type a message…')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'New conversation' })).toBeNull();
    expect(log.writes).toEqual([]);
    expect(rnsRequests('POST', '/messages')).toBe(0);
  });

  it('a pasted hash nobody heard is offered, and Enter opens it', async () => {
    renderReticulum(RNS_URL);
    const sheet = await openPicker();
    fireEvent.change(search(sheet), { target: { value: UNHEARD } });
    expect(within(sheet).getByRole('button', { name: /Start a conversation with <226a…dd05>/ })).toBeInTheDocument();
    expect(sheet).toHaveTextContent('Not heard by this source yet. A send waits for a path.');
    fireEvent.keyDown(search(sheet), { key: 'Enter' });
    expect(await screen.findByPlaceholderText('Type a message…')).toBeInTheDocument();
  });

  it('no match says how to message any peer', async () => {
    renderReticulum(RNS_URL);
    const sheet = await openPicker();
    fireEvent.change(search(sheet), { target: { value: 'zzz' } });
    expect(sheet).toHaveTextContent('No LXMF destinations match. Paste a 32-character hex hash to message any peer.');
  });

  it('no New conversation without messages write, nor for a guest', async () => {
    const readOnly = { bySource: { 'src-rns': { nodes: { read: true, write: false }, messages: { read: true, write: false } } } };
    const { unmount } = renderReticulum(RNS_URL, { permissions: readOnly });
    await within(await sidebar()).findByText('Marousi Sideband');
    expect(within(await sidebar()).queryByRole('button', { name: 'New conversation' })).toBeNull();
    unmount();
    const guest = { bySource: { 'src-rns': { nodes: { read: true, write: false }, messages: { read: true, write: true } } } };
    renderReticulum(RNS_URL, { anonymous: true, permissions: guest });
    await within(await sidebar()).findByText('Marousi Sideband');
    expect(within(await sidebar()).queryByRole('button', { name: 'New conversation' })).toBeNull();
  });
});
