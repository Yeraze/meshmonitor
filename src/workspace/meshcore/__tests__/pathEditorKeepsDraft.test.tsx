/**
 * @vitest-environment jsdom
 *
 * #6365: the inline path editor was keyed by the contact's stored path, so
 * any change to that path (a Reset, a discovery, another tab's save)
 * remounted it and dropped hops the user had not saved. An editor with
 * unsaved hops keeps them; an untouched one follows the new path.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MC } from '../../__fixtures__/meshcore';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const route = `${HELTEC}/node/${MC.glyfada}`;
const hopsList = () => within(screen.getByRole('region', { name: 'Path' })).getByRole('list', { name: 'Hops, from this radio outward' });

async function resetPath() {
  fireEvent.click(within(screen.getByRole('region', { name: 'Path' })).getByRole('button', { name: /Reset path/ }));
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(within(sheet).getByRole('button', { name: /Reset path/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

describe('the inline path editor when the stored path changes', () => {
  it('keeps hops that are not saved yet', async () => {
    renderMeshCore(route);
    await screen.findByRole('heading', { level: 1, name: 'Glyfada Beach' });
    const before = within(hopsList()).getAllByRole('button', { name: 'Remove hop' }).length;
    fireEvent.click(within(hopsList()).getAllByRole('button', { name: 'Remove hop' })[1]);
    expect(within(hopsList()).getAllByRole('button', { name: 'Remove hop' })).toHaveLength(before - 1);
    await resetPath();
    // The stored path is gone (direct now); the draft's hops stay.
    await waitFor(() => expect(screen.getAllByText(/Direct/).length).toBeGreaterThan(0));
    expect(within(hopsList()).getAllByRole('button', { name: 'Remove hop' })).toHaveLength(before - 1);
  }, 30_000);

  it('an untouched editor follows the new path', async () => {
    renderMeshCore(route);
    await screen.findByRole('heading', { level: 1, name: 'Glyfada Beach' });
    expect(within(hopsList()).getAllByRole('button', { name: 'Remove hop' }).length).toBeGreaterThan(0);
    await resetPath();
    await waitFor(() => expect(within(hopsList()).queryAllByRole('button', { name: 'Remove hop' })).toHaveLength(0));
  }, 30_000);
});
