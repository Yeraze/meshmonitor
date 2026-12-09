/**
 * @vitest-environment jsdom
 *
 * Classic's "Include replies" for unread badges: a per-viewer map preference,
 * set in You › Language & units. With it on, a device's badge also counts
 * unread channel replies and tapbacks to what this source sent (the server's
 * `includeReplies` count), as Classic's source card does. The DMs badge stays
 * direct messages only. Off by default.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '../../../components/ToastContainer';
import { renderWorkspace } from '../../test/renderWorkspace';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { renderPrefs } from '../../you/preferences/__tests__/prefsHarness';
import WorkspaceShell from '../WorkspaceShell';

const asked = () => vi.mocked(fetch).mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/api/messages/unread-by-source'));

function renderRail(preferences: Record<string, unknown> | null, opts: { route?: string; phone?: boolean } = {}) {
  return renderWorkspace(
    <ToastProvider>
      <WorkspaceShell>
        <span />
      </WorkspaceShell>
    </ToastProvider>,
    {
      route: opts.route ?? '/overview',
      phone: opts.phone,
      fixtures: {
        'GET /api/user/map-preferences': () => ({ preferences }),
        'GET /api/messages/unread-by-source': (url: URL) => {
          const replies = url.searchParams.get('includeReplies') === 'true';
          return {
            sources: {
              [SOURCE_IDS.heltec]: { directMessages: 2, ...(replies ? { channelReplies: 3 } : {}) },
              [SOURCE_IDS.g2]: { directMessages: 1, ...(replies ? { channelReplies: 3 } : {}) },
            },
          };
        },
        // The open device's own channel counts already hold its replies.
        'GET /api/messages/unread-counts': () => ({ channels: { 0: 4 }, directMessages: {} }),
      },
    },
  );
}

describe('Include replies in unread badges', () => {
  it('on: a device badge adds its unread replies', async () => {
    renderRail({ unreadIncludeReplies: true });
    const rail = await screen.findByRole('navigation', { name: 'Devices' });
    await waitFor(() => expect(within(rail).getByRole('link', { name: /Heltec MeshCore, 5 unread/ })).toBeInTheDocument());
    expect(asked().some((u) => u.includes('includeReplies=true'))).toBe(true);
  });

  it('off by default: direct messages only', async () => {
    renderRail(null);
    const rail = await screen.findByRole('navigation', { name: 'Devices' });
    await waitFor(() => expect(within(rail).getByRole('link', { name: /Heltec MeshCore, 2 unread/ })).toBeInTheDocument());
    expect(asked().some((u) => u.includes('includeReplies=true'))).toBe(false);
  });

  it('You › Language & units has the switch; turning it on saves the map preference', async () => {
    const { log } = renderPrefs('/preferences/language');
    const sw = await screen.findByRole('switch', { name: 'Include replies' }, { timeout: 8000 });
    expect(sw).not.toBeChecked();
    fireEvent.click(sw);
    await waitFor(() => expect(log.mapPrefs).toContainEqual({ unreadIncludeReplies: true }));
  });

  it("the open device's badge does not count its replies twice", async () => {
    renderRail({ unreadIncludeReplies: true }, { route: `/source/${SOURCE_IDS.g2}/channels` });
    const rail = await screen.findByRole('navigation', { name: 'Devices' });
    // 1 DM + 4 channel messages (which already hold the 3 replies), not 8.
    await waitFor(() => expect(within(rail).getByRole('link', { name: /Station G2, 5 unread/ })).toBeInTheDocument());
    await waitFor(() => expect(within(rail).getByRole('link', { name: /Heltec MeshCore, 5 unread/ })).toBeInTheDocument());
  });

  it("on the phone the DMs tab stays direct messages only, and another device's square adds its replies", async () => {
    renderRail({ unreadIncludeReplies: true }, { route: `/source/${SOURCE_IDS.g2}/channels`, phone: true });
    await waitFor(() => expect(screen.getByRole('link', { name: /Heltec MeshCore, 5 unread/ })).toBeInTheDocument());
    const tabs = screen.getByRole('navigation', { name: /tab/i });
    expect(within(tabs).getByRole('link', { name: /, 1 unread$/ })).toBeInTheDocument();
  });

  it('a signed-out viewer has no switch, and settings search does not offer it', async () => {
    renderPrefs('/preferences/language', { anonymous: true });
    await screen.findByText('Time Format', {}, { timeout: 8000 });
    expect(screen.queryByRole('switch', { name: 'Include replies' })).toBeNull();
    fireEvent.keyDown(document, { key: ',', metaKey: true });
    const d = within(await screen.findByRole('dialog', { name: 'Search settings' }));
    fireEvent.change(d.getByRole('combobox', { name: 'Search settings' }), { target: { value: 'include replies' } });
    expect(d.queryByRole('option', { name: /Include replies/ })).toBeNull();
  });

  it('with the unread indicator off, the switch is hidden, as Classic hides it', async () => {
    renderPrefs('/preferences/language', { fixtures: { 'GET /api/user/map-preferences': () => ({ preferences: { unreadIndicatorEnabled: false } }) } });
    await screen.findByText('Time Format', {}, { timeout: 8000 });
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('/api/user/map-preferences'))).toBe(true));
    await waitFor(() => expect(screen.queryByRole('switch', { name: 'Include replies' })).toBeNull());
  });
});
