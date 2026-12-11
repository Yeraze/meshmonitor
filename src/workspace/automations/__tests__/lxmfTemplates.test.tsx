/**
 * @vitest-environment jsdom
 *
 * The Meshtastic channel / LXMF forward templates (#6776) install from the
 * Workspace wizard: it reuses Classic's template list, field input and install
 * checks, so the Reticulum source filter and hash validation apply unchanged.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { nonGet, renderRules } from './renderRules';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./socketMock')).socketMock(orig));

const TEMPLATES = '/overview/automations/templates';

describe('LXMF forward templates in the Workspace wizard', () => {
  it('lists both LXMF templates in the gallery', async () => {
    renderRules(TEMPLATES);
    await screen.findByText('Auto-Ack');
    const hrefs = screen.getAllByRole('link', { name: 'Use template' }).map((l) => l.getAttribute('href'));
    expect(hrefs).toContain(`${TEMPLATES}/mt-lxmf-forward`);
    expect(hrefs).toContain(`${TEMPLATES}/mt-lxmf-two-way`);
  });

  it('offers only Reticulum devices for the Reticulum source field', async () => {
    renderRules(`${TEMPLATES}/mt-lxmf-forward`);
    const wizard = await screen.findByRole('complementary', { name: /LXMF/ });
    expect(await within(wizard).findByRole('checkbox', { name: /Reticulum node/ })).toBeInTheDocument();
    const retField = within(wizard).getByText('Reticulum source').closest('div') as HTMLElement;
    expect(within(retField).queryByRole('checkbox', { name: /Station G2|Heltec MeshCore|Rooftop RAK|Athens MQTT/ })).toBeNull();
  });

  it('shows validate() errors and installs nothing for a bad hash', async () => {
    renderRules(`${TEMPLATES}/mt-lxmf-forward`);
    const wizard = await screen.findByRole('complementary', { name: /LXMF/ });
    await within(wizard).findByRole('checkbox', { name: /Reticulum node/ });
    for (const name of [/Station G2/, /LongFast/, /Reticulum node/]) fireEvent.click(within(wizard).getByRole('checkbox', { name }));
    const box = within(wizard).getByPlaceholderText(/32 hex characters each/);
    fireEvent.change(box, { target: { value: 'xyz' } });
    fireEvent.click(within(wizard).getByRole('button', { name: 'Install' }));
    fireEvent.click(within(wizard).getByRole('button', { name: /Install/ }));
    expect(await within(wizard).findByRole('alert')).toHaveTextContent('Not an LXMF address (32 hex characters): xyz');
    expect(nonGet()).toHaveLength(0);
  });
});
