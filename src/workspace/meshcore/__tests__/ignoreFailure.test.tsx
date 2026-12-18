/**
 * @vitest-environment jsdom
 *
 * #6365: Ignore on a MeshCore contact's Organise menu dropped a failed
 * request silently (the promise was voided), so nothing said the node was
 * not ignored. A failure now says so.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { MC } from '../../__fixtures__/meshcore';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

describe('Ignore on a MeshCore contact', () => {
  it('says so when the request fails', async () => {
    renderMeshCore(`${HELTEC}/node/${MC.glyfada}`, {
      phone: true,
      fixtures: { 'POST /api/sources/:id/meshcore/ignored-nodes': () => new Response(JSON.stringify({ success: false, error: 'database is locked' }), { status: 500 }) },
    });
    await screen.findByRole('heading', { level: 1, name: 'Glyfada Beach' });
    fireEvent.click(screen.getByRole('button', { name: 'Organise' }));
    const panel = await screen.findByRole('tabpanel');
    fireEvent.click(within(panel).getByRole('button', { name: 'Ignore' }));
    expect(await screen.findByText(/database is locked|Could not save/)).toBeInTheDocument();
  }, 30_000);
});
