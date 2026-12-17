/**
 * @vitest-environment jsdom
 *
 * #6365: an unsaved MeshCore channel draft was dropped without asking by
 * Reorder, by Edit on another row and by Add, and a Delete cleared the editor
 * before the request, so a failed delete lost the draft too. Each of those now
 * asks first (Keep editing keeps it), Edit on the row being edited keeps it,
 * and a failed Delete leaves the editor as it was.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const route = `${HELTEC}/settings/channels`;
const discardSheet = () => screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
const name = () => screen.getByLabelText('Name') as HTMLInputElement;

async function draftOps(fixtures?: Record<string, unknown>) {
  const view = renderMeshCore(route, fixtures ? { fixtures: fixtures as never } : {});
  await screen.findByText('Key from the name');
  fireEvent.click(screen.getAllByRole('button', { name: /^Edit .*ops/ })[0]);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'ops-renamed' } });
  return view;
}

async function keepEditing() {
  const sheet = await discardSheet();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Keep editing' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(name().value).toBe('ops-renamed');
}

describe('MeshCore channel draft', () => {
  it('Reorder asks first', async () => {
    await draftOps();
    fireEvent.click(screen.getByRole('button', { name: /Reorder slots on device/ }));
    await keepEditing();
  }, 30_000);

  it('Edit on another row asks first', async () => {
    await draftOps();
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit .*athens/ })[0]);
    await keepEditing();
  }, 30_000);

  it('Add asks first', async () => {
    await draftOps();
    fireEvent.click(screen.getByRole('button', { name: /Add channel/ }));
    await keepEditing();
  }, 30_000);

  it('Discard changes then goes on to the other row', async () => {
    await draftOps();
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit .*athens/ })[0]);
    fireEvent.click(within(await discardSheet()).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(name().value).toBe('#athens'));
  }, 30_000);

  it('Edit on the row being edited keeps the draft', async () => {
    await draftOps();
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit .*ops/ })[0]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(name().value).toBe('ops-renamed');
  }, 30_000);

  it('a failed Delete keeps the draft', async () => {
    await draftOps({ 'DELETE /api/channels/:idx': () => new Response(JSON.stringify({ success: false, error: 'radio busy' }), { status: 500 }) });
    fireEvent.click(screen.getAllByRole('button', { name: /^Delete .*ops/ })[0]);
    const sheet = await screen.findByRole('dialog', { name: /Delete/ });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete' }));
    await screen.findByText(/Failed to delete channel/);
    expect(name().value).toBe('ops-renamed');
  }, 30_000);
});
