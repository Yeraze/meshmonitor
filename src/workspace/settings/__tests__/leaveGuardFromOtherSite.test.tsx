/**
 * @vitest-environment jsdom
 *
 * The tab came from another page before the app (a link from elsewhere), so the settings page is
 * the app's first entry but not the tab's. Discard on a Back must still leave, to that page, as
 * before the first-entry fix (final review of the first-entry fix). Its own file: a fresh history.
 */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import LeaveGuard from '../LeaveGuard';

const pending = { scope: '/s', title: 'Send over MQTT (no radio)', changes: ['Short name'], discard: vi.fn() };

describe('leave guard after a page from elsewhere', () => {
  it('Discard on Back leaves to the page before the app', async () => {
    window.history.replaceState(null, '', '/elsewhere');
    window.history.pushState(null, '', '/s');
    window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/s" element={<LeaveGuard base="/s" pending={pending} />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </BrowserRouter>,
    );
    await waitFor(() => expect(window.history.length).toBe(3));
    await act(async () => {
      window.history.back();
      await new Promise((r) => setTimeout(r, 50));
    });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /discard/i }));
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(window.location.pathname).toBe('/elsewhere');
  });
});
