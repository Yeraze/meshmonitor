/**
 * @vitest-environment jsdom
 *
 * #6365: the Quiet nodes page rendered before the Security page's
 * not-connected / error check, so a failed read showed an empty list ("no
 * quiet nodes") with the default threshold. It now shows the same error (or
 * not-connected) view the Security page does.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { G2, renderTools } from './renderTools';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

describe('Quiet nodes when the security read fails', () => {
  it('shows the error with Retry, not an empty list', async () => {
    renderTools(`${G2}/security/quiet`, {
      fixtures: { 'GET /api/security/key-mismatches': () => new Response(JSON.stringify({ error: 'database is locked' }), { status: 500 }) },
    } as never);
    expect(await screen.findByText(/database is locked/, {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry|Try again/ })).toBeInTheDocument();
    expect(screen.queryByText('Penteli Hut')).toBeNull();
    expect(screen.getByRole('link', { name: 'Security' })).toHaveAttribute('href', `${G2}/security`);
  }, 30_000);
});
