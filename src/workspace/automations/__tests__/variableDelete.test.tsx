/**
 * @vitest-environment jsdom
 *
 * #6365: on Automations › Variables every row's button was named only
 * "Delete", and the delete sheet had no busy state, so a second press while
 * the request ran sent a second DELETE. Each row's button names its variable,
 * and the sheet is busy while it deletes.
 */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderRules } from './renderRules';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./socketMock')).socketMock(orig));

const deletes = () => vi.mocked(globalThis.fetch).mock.calls.filter(([, init]) => init?.method === 'DELETE').length;

describe('deleting a variable', () => {
  it('names the variable on its button, and sends one DELETE for two presses', async () => {
    let finish!: () => void;
    const held = new Promise<void>((r) => (finish = r));
    renderRules('/overview/automations/variables', {
      fixtures: {
        'DELETE /api/automations/variables/:id': async () => {
          await held;
          return { success: true };
        },
      },
    } as never);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete welcomed' }));
    const sheet = await screen.findByRole('dialog', { name: 'Delete variable “welcomed”?' });
    const confirm = within(sheet).getByRole('button', { name: 'Delete' });
    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    await waitFor(() => expect(confirm).toBeDisabled());
    expect(deletes()).toBe(1);
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deletes()).toBe(1);
  });
});
