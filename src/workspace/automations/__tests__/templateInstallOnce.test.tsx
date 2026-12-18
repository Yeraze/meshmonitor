/**
 * @vitest-environment jsdom
 *
 * #6365: after a template installed, Install stayed enabled, so a second press
 * installed the same rules again as duplicates. Once something is installed,
 * Install is done; a template whose every rule failed may be tried again.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { nonGet, renderRules } from './renderRules';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./socketMock')).socketMock(orig));

describe('template wizard after an install', () => {
  it('Install is off once the rules are installed', async () => {
    renderRules('/overview/automations/templates/auto-ack');
    const wizard = await screen.findByRole('complementary', { name: 'Auto-Ack' });
    fireEvent.click(within(wizard).getByRole('button', { name: 'Install' }));
    await within(wizard).findByRole('list', { name: 'Install results' });
    await waitFor(() => expect(within(wizard).getByRole('button', { name: /Install/ })).toBeDisabled());
    fireEvent.click(within(wizard).getByRole('button', { name: /Install/ }));
    await new Promise((r) => setTimeout(r, 100));
    expect(nonGet()).toHaveLength(1);
  });
});
