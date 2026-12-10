/**
 * @vitest-environment jsdom
 *
 * A Reticulum device's settings list its notifications (Classic's
 * Notifications view for that source): direct messages, new destinations
 * with Classic's note, and bridge-link server events. No channel, low-battery
 * or inactive-node rows, which Reticulum cannot raise. The Global Settings
 * link stays.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { defaultNotificationPreferences } from '../../../utils/notificationDefaults';
import { RNS_URL, renderReticulum } from '../../reticulum/__tests__/renderReticulum';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

function fixtures() {
  const posts: unknown[] = [];
  const prefs = { ...defaultNotificationPreferences() };
  return {
    posts,
    handlers: {
      'GET /api/push/preferences': (u: URL) => (u.searchParams.get('sourceId') === 'src-rns' ? { ...prefs } : undefined),
      'POST /api/push/preferences': (_u: URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        posts.push(body);
        Object.assign(prefs, body);
        return { success: true };
      },
      'GET /api/push/status': () => ({ configured: true, publicKey: 'BPub', subject: 'mailto:ops@example.org', subscriptionCount: 0 }),
    },
  };
}

describe('Reticulum notifications', () => {
  it('the settings list has Notifications beside the Global Settings link', async () => {
    renderReticulum(`${RNS_URL}/settings`, { fixtures: fixtures().handlers });
    const nav = await screen.findByRole('navigation', { name: 'Settings' }, { timeout: 10_000 });
    expect(await within(nav).findByRole('link', { name: 'Notifications' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /Global Settings/ })).toHaveAttribute('href', '/server/general');
  });

  it("shows what Reticulum can raise, with Classic's notes, and saves to this source", async () => {
    const f = fixtures();
    renderReticulum(`${RNS_URL}/settings/notifications`, { fixtures: f.handlers });
    const dm = await screen.findByRole('switch', { name: 'Direct Messages' }, { timeout: 10_000 });
    expect(screen.getByRole('switch', { name: 'Newly Found Nodes' })).toBeInTheDocument();
    expect(screen.getByText(/A Reticulum network can be large/)).toBeInTheDocument();
    expect(screen.getByText(/Reticulum has no channels, traces, waypoints or node-health alerts/)).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Notify on Low Battery' })).toBeNull();
    expect(screen.queryByRole('switch', { name: /inactive/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Advanced/ }));
    expect(await screen.findByText(/Reticulum bridge connection lost/)).toBeInTheDocument();
    fireEvent.click(dm);
    await waitFor(() => expect(f.posts.some((p) => 'enableDirectMessages' in (p as object))).toBe(true));
  });
});
