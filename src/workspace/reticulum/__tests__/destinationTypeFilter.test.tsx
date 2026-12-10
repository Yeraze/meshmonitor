/**
 * @vitest-environment jsdom
 *
 * Destinations has Classic's type filter (#6709): pick one or more
 * destination types (app.aspects) to show only those, remembered per source
 * in this browser. Sort, then type, then search, as Classic; with nothing
 * left, Classic's "no match" line and Clear filters. A local view: no request.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { RNS_URL, renderReticulum } from './renderReticulum';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const KEY = 'reticulum.destinations.typeFilter.src-rns';
const table = () => within(screen.getByRole('table'));
afterEach(() => localStorage.clear());

describe('destination type filter', () => {
  it('shows only the picked type and remembers it for this source', async () => {
    renderReticulum(`${RNS_URL}/destinations`);
    await within(await screen.findByRole('table', {}, { timeout: 8000 })).findByText('Psychiko NomadNet');
    fireEvent.click(screen.getByRole('button', { name: 'All types' }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /^lxmf\.delivery/ }));
    expect(await screen.findByRole('button', { name: 'Type: lxmf.delivery' })).toBeInTheDocument();
    expect(table().queryByText('Psychiko NomadNet')).toBeNull();
    expect(table().getByText('Marousi Sideband')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(['lxmf.delivery']);
  });

  it('a saved type and a search that leave nothing show the no-match line, and Clear filters clears both', async () => {
    localStorage.setItem(KEY, JSON.stringify(['nomadnetwork.node']));
    renderReticulum(`${RNS_URL}/destinations`);
    await within(await screen.findByRole('table', {}, { timeout: 8000 })).findByText('Psychiko NomadNet');
    expect(table().queryByText('Marousi Sideband')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: /Search destinations/ }), { target: { value: 'kifisia' } });
    const none = await screen.findByText('No destinations match the current filters');
    fireEvent.click(within(none.parentElement!).getByRole('button', { name: 'Clear filters' }));
    expect(await within(await screen.findByRole('table')).findByText('Marousi Sideband')).toBeInTheDocument();
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
