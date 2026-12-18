/**
 * @vitest-environment jsdom
 *
 * #6365: a keyword list or a waypoint coordinate whose save failed rolled
 * the stored value back, but the box kept showing the typed text, so the
 * page read as if the new value were in force. After a failed save the box
 * shows the stored value again, beside the error.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { g2, renderSettings } from './renderSettings';
import { meshmonitorFixtures } from './meshmonitorFixtures';
import { defaultNotificationPreferences } from '../../../utils/notificationDefaults';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

afterEach(() => vi.restoreAllMocks());

const T = { timeout: 10_000 };
const failing = () => ({
  ...meshmonitorFixtures(),
  // Waypoint arrivals on, centred on Athens.
  'GET /api/push/preferences': () => ({ ...defaultNotificationPreferences(), notifyOnWaypoint: true, waypointCenterLat: 37.98, waypointCenterLon: 23.72 }),
  'POST /api/push/preferences': () => new Response(JSON.stringify({ error: 'database is locked' }), { status: 500 }),
});

async function openAdvanced() {
  const advanced = await screen.findByRole('button', { name: /^Advanced · message format/ }, T);
  if (advanced.getAttribute('aria-expanded') !== 'true') fireEvent.click(advanced);
}

describe('notification rows after a failed save', () => {
  it('a keyword list shows the stored words again', async () => {
    renderSettings(`${g2}/settings/notifications`, { fixtures: failing() });
    await openAdvanced();
    const box = (await screen.findByLabelText('Whitelist (Always Notify)', {}, T)) as HTMLTextAreaElement;
    const stored = box.value;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'storm' } });
    fireEvent.blur(box);
    await screen.findByText(/Failed to save/i, {}, T);
    await waitFor(() => expect(box.value).toBe(stored));
  });

  it('a waypoint coordinate shows the stored value again', async () => {
    renderSettings(`${g2}/settings/notifications`, { fixtures: failing() });
    await openAdvanced();
    const lat = (await screen.findByLabelText('latitude', {}, T)) as HTMLInputElement;
    await waitFor(() => expect(lat.value).toBe('37.98'));
    const stored = lat.value;
    fireEvent.focus(lat);
    fireEvent.change(lat, { target: { value: '37.9' } });
    fireEvent.blur(lat);
    await screen.findByText(/Failed to save/i, {}, T);
    await waitFor(() => expect(lat.value).toBe(stored));
  });
});
