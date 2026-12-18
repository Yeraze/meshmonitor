/**
 * @vitest-environment jsdom
 *
 * #6365: the MQTT receptions Clear sheet had no busy state, so a second press
 * while the first request ran sent a second DELETE. The sheet is busy while
 * it clears, and two presses send one request.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderReceptions } from './renderReceptions';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const deletes = () => vi.mocked(globalThis.fetch).mock.calls.filter(([, init]) => init?.method === 'DELETE').length;

describe('MQTT receptions Clear', () => {
  it('is busy while it clears, and two presses send one request', async () => {
    let finish!: () => void;
    const held = new Promise<void>((r) => (finish = r));
    renderReceptions({
      fixtures: {
        'DELETE /api/sources/:id/mqtt/packets': async () => {
          await held;
          return { success: true, data: { deleted: 6 } };
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));
    const sheet = await screen.findByRole('dialog', { name: 'Clear' });
    const confirm = within(sheet).getByRole('button', { name: 'Clear' });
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
