/**
 * @vitest-environment jsdom
 *
 * #6365: on a repeater's page, Ping, Trace path and Share contact ran from the
 * header menus but their results showed nowhere: the result card existed
 * only on a companion's overview. A repeater's overview now shows them.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MC } from '../../__fixtures__/meshcore';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const route = `${HELTEC}/node/${MC.lycabettus}`;

async function ask(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Ask the node' }));
  const panel = await screen.findByRole('tabpanel');
  fireEvent.click(within(panel).getByRole('button', { name }));
}

describe('a repeater overview shows what was asked', () => {
  it('the ping result', async () => {
    renderMeshCore(route, { phone: true });
    await screen.findByRole('heading', { level: 1, name: 'Lycabettus Repeater' });
    await ask('Ping');
    expect(await screen.findByText(/RTT 412 ms/)).toBeInTheDocument();
  }, 30_000);

  it('the trace result', async () => {
    renderMeshCore(route, { phone: true });
    await screen.findByRole('heading', { level: 1, name: 'Lycabettus Repeater' });
    await ask('Trace path');
    expect(await screen.findByText(/per-hop SNR/)).toBeInTheDocument();
  }, 30_000);

  it('no result card before anything is asked', async () => {
    renderMeshCore(route, { phone: true });
    await screen.findByRole('heading', { level: 1, name: 'Lycabettus Repeater' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Ask the node' })).toBeNull());
  }, 30_000);
});
