/**
 * @vitest-environment jsdom
 *
 * #6365: the server leaves `channels` out of `/unread-counts` for a viewer who can read
 * messages but not channel 0. The rail must not throw on that reply.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { ToastProvider } from '../../../components/ToastContainer';
import WorkspaceShell from '../WorkspaceShell';

const requested = (path: string) =>
  vi.mocked(globalThis.fetch).mock.calls.some(([u]) => String(typeof u === 'string' ? u : u instanceof URL ? u.href : (u as Request).url).includes(path));

describe('rail with an unread-counts reply that has no channels', () => {
  it('renders the rail instead of throwing', async () => {
    renderWorkspace(
      <ToastProvider>
        <WorkspaceShell>
          <span>page body</span>
        </WorkspaceShell>
      </ToastProvider>,
      {
        route: `/source/${SOURCE_IDS.g2}/channels`,
        fixtures: {
          'GET /api/user/map-preferences': () => ({ preferences: null }),
          'GET /api/messages/unread-counts': () => ({ directMessages: {} }),
        } as never,
      },
    );
    const rail = await screen.findByRole('navigation', { name: 'Devices' });
    await waitFor(() => expect(requested('/api/messages/unread-counts')).toBe(true));
    // Give the reply time to land and re-render.
    await new Promise((r) => setTimeout(r, 50));
    expect(within(rail).getByRole('link', { name: /Station G2/ })).toBeInTheDocument();
    expect(screen.getByText('page body')).toBeInTheDocument();
  });
});
