/**
 * @vitest-environment jsdom
 *
 * Desktop device map: Escape closes the open side panel (Layers drawer, node
 * peek, neighbour peek share one slot), one layer per press. A node menu or a
 * sheet open above it takes the Escape first.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from '../../chat/__tests__/renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const route = `/source/${SOURCE_IDS.g2}/map`;
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

async function openPeek(name = 'Kifisia Rooftop') {
  const list = await screen.findByRole('list', { name: 'On the map' }, { timeout: 5000 });
  fireEvent.click(await within(list).findByRole('button', { name: new RegExp(name) }));
  return screen.findByRole('complementary', { name });
}

describe('Escape on the desktop map', () => {
  it('closes the Layers drawer', async () => {
    renderChat(route);
    fireEvent.click(await screen.findByRole('button', { name: /^Layers/ }, { timeout: 5000 }));
    await screen.findByTestId('layers-drawer');
    escape();
    await waitFor(() => expect(screen.queryByTestId('layers-drawer')).toBeNull());
  });

  it('closes the node peek', async () => {
    renderChat(route);
    await openPeek();
    escape();
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Kifisia Rooftop' })).toBeNull());
  });

  it('an open node menu closes first, then the peek', async () => {
    renderChat(route);
    const peek = await openPeek();
    fireEvent.click(within(peek).getByRole('button', { name: 'Organise' }));
    expect(screen.getByRole('group', { name: 'Organise' })).toBeInTheDocument();
    escape();
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Organise' })).toBeNull());
    expect(screen.getByRole('complementary', { name: 'Kifisia Rooftop' })).toBeInTheDocument();
    escape();
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Kifisia Rooftop' })).toBeNull());
  });

  it('a sheet open above the drawer takes the Escape', async () => {
    renderChat(route);
    fireEvent.click(await screen.findByRole('button', { name: /^Layers/ }, { timeout: 5000 }));
    await screen.findByTestId('layers-drawer');
    fireEvent.click(screen.getByRole('button', { name: /More filters/ }));
    await screen.findByText('Filter Mode');
    escape();
    await waitFor(() => expect(screen.queryByText('Filter Mode')).toBeNull());
    expect(screen.getByTestId('layers-drawer')).toBeInTheDocument();
  });
});

describe('Escape in the toolbar search', () => {
  it('clears the search and leaves the open panel alone; a second Escape leaves the field', async () => {
    renderChat(route);
    fireEvent.click(await screen.findByRole('button', { name: /^Layers/ }, { timeout: 5000 }));
    await screen.findByTestId('layers-drawer');
    const search = screen.getAllByRole('searchbox', { name: 'Filter nodes' })[0] as HTMLInputElement;
    search.focus();
    fireEvent.change(search, { target: { value: 'kif' } });
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search.value).toBe('');
    expect(screen.getByTestId('layers-drawer')).toBeInTheDocument();
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).not.toHaveFocus();
    expect(screen.getByTestId('layers-drawer')).toBeInTheDocument();
  });
});
