/**
 * @vitest-environment jsdom
 *
 * Solar Monitoring carries Classic's calls-per-grid table: for each grid size,
 * how many cells today's active nodes fall in and how many Open-Meteo calls a
 * day that makes at the chosen refresh, with the chosen grid marked. On the
 * phone's Solar page too. It reads the usage once; it calls nothing itself.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderServer } from './serverHarness';

const PATH = '/server/background-jobs';

async function table() {
  return within(await screen.findByTestId('solar-usage-estimate', {}, { timeout: 10_000 })).getByRole('table');
}

describe('Open-Meteo calls per grid', () => {
  it('lists every grid size with its cells and calls a day, marking the chosen one', async () => {
    renderServer(PATH);
    const t = await table();
    expect(screen.getByText(/42 nodes heard in the last 7 days\. Calls per day at a refresh every 3 h/)).toBeInTheDocument();
    const rows = within(t).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual(['0.05°30up to 240', '0.1°12up to 96', '0.25°4up to 32', '0.5°2up to 16', '1°1up to 8']);
    expect(rows[1]).toHaveAttribute('aria-current', 'true');
  });

  it('shows on the phone Solar page too', async () => {
    renderServer(PATH, { phone: true });
    fireEvent.click(await screen.findByRole('link', { name: /Solar Monitoring/ }, { timeout: 10_000 }));
    await table();
  });
});
