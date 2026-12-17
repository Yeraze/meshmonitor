/**
 * @vitest-environment jsdom
 *
 * #6365: a channel's draft must not follow the user to the next channel. The
 * thread is one component across channel routes, so without a key the draft
 * store (and a send in flight) carried over: text typed in #athens showed up in
 * #Public's composer, where Send would post it to the wrong channel.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const composer = () => screen.getByRole('combobox') as HTMLTextAreaElement;

describe('MeshCore channel switch', () => {
  it('starts the next channel with an empty composer', async () => {
    renderMeshCore(`${HELTEC}/channel/1`);
    await screen.findAllByRole('log');
    await waitFor(() => expect(composer().placeholder).toMatch(/athens/));
    fireEvent.change(composer(), { target: { value: 'meant for athens only' } });
    expect(composer().value).toBe('meant for athens only');

    fireEvent.click(screen.getAllByRole('link').find((a) => a.getAttribute('href')?.endsWith('/channel/0'))!);
    await waitFor(() => expect(composer().placeholder).toMatch(/Public/));
    expect(composer().value).toBe('');
  }, 30_000);
});
