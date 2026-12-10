/**
 * @vitest-environment jsdom
 *
 * Server › Scripts carries Classic's Script Secrets panel for admins: the
 * stored names (never a value), add, replace and delete through the same
 * admin-only routes. Anyone else never reaches the page, so nothing is read.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { grants, renderServer } from './serverHarness';

const PATH = '/server/scripts';
const urls = () => vi.mocked(fetch).mock.calls.map(([u]) => String(u));

describe('Script Secrets on Server › Scripts', () => {
  it('an admin sees the stored secret names and adds one', async () => {
    const { log } = renderServer(PATH);
    expect(await screen.findByRole('heading', { name: /Script Secrets/ }, { timeout: 10_000 })).toBeInTheDocument();
    expect(await screen.findByText('WEATHER_API_KEY')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'NEW_KEY' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'secret-value' } });
    fireEvent.click(screen.getByRole('button', { name: /Add secret/ }));
    await waitFor(() => expect(log.writes).toContainEqual({ method: 'PUT', path: '/api/script-secrets/NEW_KEY', body: { value: 'secret-value' } }));
  });

  it('a settings writer who is not an admin reads no secrets', async () => {
    renderServer(PATH, { permissions: grants({ write: true }) });
    await screen.findByText("You don't have permission to do this");
    await new Promise((r) => setTimeout(r, 30));
    expect(urls().some((u) => u.includes('/api/script-secrets'))).toBe(false);
  });
});
