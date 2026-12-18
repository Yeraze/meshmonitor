/**
 * @vitest-environment jsdom
 *
 * #6365: "Include replies" is the viewer's own map preference, but the row
 * took the page's settings:write gate, so a signed-in viewer without it saw
 * the switch disabled.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderPrefs } from './prefsHarness';

describe('Include replies without settings:write', () => {
  it('stays the viewer\'s to change', async () => {
    renderPrefs('/preferences/language', {
      permissions: { global: {}, bySource: {} },
      fixtures: { 'GET /api/user/map-preferences': () => ({ preferences: null }), 'POST /api/user/map-preferences': () => ({ success: true }) },
    });
    await screen.findByText('View only');
    const row = await screen.findByRole('switch', { name: 'Include replies' });
    expect(row).toBeEnabled();
    fireEvent.click(row);
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(([u, i]) => String(u).includes('/api/user/map-preferences') && i?.method === 'POST' && String(i.body).includes('"unreadIncludeReplies":true')),
      ).toBe(true),
    );
  });
});
