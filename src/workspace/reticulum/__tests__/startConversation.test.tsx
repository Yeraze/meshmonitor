/**
 * @vitest-environment jsdom
 *
 * Start a Reticulum conversation from a destination (#6710), as Classic's
 * "Send message": an LXMF delivery destination, for a viewer with
 * messages:write on the source. It opens the thread and sends nothing.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { RNS } from '../../__fixtures__/reticulum';
import { RNS_URL, renderReticulum, rnsRequests } from './renderReticulum';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const DESTINATIONS = `${RNS_URL}/destinations`;
const open = async (name: string) => {
  const table = await screen.findByRole('table', {}, { timeout: 8000 });
  fireEvent.click(within(table).getByText(name));
};

describe('start a Reticulum conversation from a destination', () => {
  it('an LXMF delivery destination offers Send message, which opens its thread', async () => {
    const { log } = renderReticulum(DESTINATIONS);
    await open('Marousi Sideband');
    fireEvent.click(await screen.findByRole('link', { name: 'Send message' }));
    expect(await screen.findByPlaceholderText('Type a message…')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(log.writes).toEqual([]);
    expect(rnsRequests('POST', '/messages')).toBe(0);
  });

  it('no Send message without messages write', async () => {
    renderReticulum(DESTINATIONS, { permissions: { bySource: { 'src-rns': { nodes: { read: true, write: false }, messages: { read: true, write: false } } } } });
    await open('Marousi Sideband');
    await screen.findByRole('complementary', { name: 'Marousi Sideband' });
    expect(screen.queryByRole('link', { name: 'Send message' })).toBeNull();
  });

  it('no Send message for a guest', async () => {
    renderReticulum(DESTINATIONS, { anonymous: true, permissions: { bySource: { 'src-rns': { nodes: { read: true, write: false }, messages: { read: true, write: false } } } } });
    await open('Marousi Sideband');
    await screen.findByRole('complementary', { name: 'Marousi Sideband' });
    expect(screen.queryByRole('link', { name: 'Send message' })).toBeNull();
  });

  // A guest cannot compose in the thread (LxmfThread asks them to log in), even with an anonymous write grant.
  it('no Send message for a guest granted messages write', async () => {
    renderReticulum(DESTINATIONS, { anonymous: true, permissions: { bySource: { 'src-rns': { nodes: { read: true, write: false }, messages: { read: true, write: true } } } } });
    await open('Marousi Sideband');
    await screen.findByRole('complementary', { name: 'Marousi Sideband' });
    expect(screen.queryByRole('link', { name: 'Send message' })).toBeNull();
  });

  it('no Send message for a non-LXMF destination', async () => {
    renderReticulum(DESTINATIONS);
    await open('Psychiko NomadNet');
    await screen.findByRole('complementary', { name: 'Psychiko NomadNet' });
    expect(screen.queryByRole('link', { name: 'Send message' })).toBeNull();
  });

  it("no Send message inside the conversation's own panel", async () => {
    renderReticulum(`${RNS_URL}/dm/${RNS.kifisia}`, { phone: true });
    await screen.findByText('Bringing water either way', {}, { timeout: 8000 });
    fireEvent.click(screen.getByRole('button', { name: 'Destination' }));
    const sheet = await screen.findByRole('dialog', { name: 'Kifisia Sideband' });
    expect(within(sheet).getByRole('button', { name: /Copy/ })).toBeInTheDocument();
    expect(within(sheet).queryByRole('link', { name: 'Send message' })).toBeNull();
  });
});
