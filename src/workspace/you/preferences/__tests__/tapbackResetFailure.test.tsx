/**
 * @vitest-environment jsdom
 *
 * #6365: Reset to Defaults closed its sheet whether or not the tapbacks were
 * saved: the shared editor caught the failure, and the save itself did not
 * read the reply's status, so a refused save looked like a success. A failed
 * reset now keeps the sheet open (the toast says it failed).
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderPrefs } from './prefsHarness';

describe('Reset to Defaults when the save fails', () => {
  it('keeps the sheet open', async () => {
    renderPrefs('/preferences/appearance', {
      fixtures: {
        'POST /api/settings': (_u: URL, init?: RequestInit) =>
          String(init?.body).includes('customTapbackEmojis')
            ? new Response(JSON.stringify({ error: 'database is locked' }), { status: 500 })
            : { success: true },
      } as never,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Reset to Defaults' }));
    const sheet = await screen.findByRole('dialog', { name: 'Reset to Defaults' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Reset to Defaults' }));
    expect(await screen.findByText('Failed to save changes')).toBeInTheDocument();
    await waitFor(() => expect(within(sheet).getByRole('button', { name: 'Reset to Defaults' })).toBeEnabled());
    expect(screen.getByRole('dialog', { name: 'Reset to Defaults' })).toBeInTheDocument();
  });
});
