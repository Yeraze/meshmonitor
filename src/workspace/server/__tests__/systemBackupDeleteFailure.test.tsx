/**
 * @vitest-environment jsdom
 *
 * #6365: a system backup whose delete failed closed its sheet as if it were
 * gone. The sheet now stays open after a failure (the toast says why), so
 * Delete can be pressed again or cancelled.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderServer } from './serverHarness';

describe('deleting a system backup fails', () => {
  it('keeps the sheet open', async () => {
    renderServer('/server/backup', {
      fixtures: { 'DELETE /api/system/backup/delete/:dirname': () => new Response(JSON.stringify({ error: 'disk is read-only' }), { status: 500 }) },
    } as never);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete meshmonitor-2026-11-16-030000' }));
    const sheet = await screen.findByRole('dialog', { name: 'Delete' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/disk is read-only/)).toBeInTheDocument();
    await waitFor(() => expect(within(sheet).getByRole('button', { name: 'Delete' })).toBeEnabled());
    expect(screen.getByRole('dialog', { name: 'Delete' })).toBeInTheDocument();
  });
});
