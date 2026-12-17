/**
 * @vitest-environment jsdom
 *
 * #6365: turning a device's switch on posts enableWebPush: true, but the
 * page read the preference from a cache that never refreshed (staleTime
 * Infinity), so with Web Push off for that device the switch snapped back
 * to off after a successful save.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { ToastProvider } from '../../../components/ToastContainer';
import { defaultNotificationPreferences } from '../../../utils/notificationDefaults';
import WorkspaceShell from '../../shell/WorkspaceShell';
import NotificationsPage from '../NotificationsPage';
import { stubPush } from '../../test/pushStub';

describe('You › Notifications, Web Push off on the server', () => {
  it('turning the switch on leaves it on', async () => {
    stubPush();
    // Stored on the server, but the GET is never re-read before the switch settles.
    let webPush = false;
    renderWorkspace(
      <ToastProvider>
        <WorkspaceShell>
          <NotificationsPage />
        </WorkspaceShell>
      </ToastProvider>,
      {
        route: '/you/notifications',
        phone: true,
        fixtures: {
          'POST /api/push/subscription-status': (_url, init) => ({ subscribed: JSON.parse(String(init?.body)).sourceId === SOURCE_IDS.g2, otherSources: 0 }),
          'GET /api/push/preferences': () => ({ ...defaultNotificationPreferences(), enableWebPush: webPush }),
          'POST /api/push/preferences': (_u, init) => {
            if (JSON.parse(String(init?.body)).enableWebPush === true) webPush = true;
            return { success: true };
          },
          'GET /api/push/vapid-key': () => ({ publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' }),
          'POST /api/push/subscribe': () => ({ success: true }),
        },
      },
    );
    const g2 = await screen.findByRole('switch', { name: 'Station G2' });
    await waitFor(() => expect(g2).toBeEnabled());
    await waitFor(() => expect(g2).not.toBeChecked());
    fireEvent.click(g2);
    await waitFor(() => expect(webPush).toBe(true));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Station G2' })).toBeEnabled());
    expect(screen.getByRole('switch', { name: 'Station G2' })).toBeChecked();
  });
});
