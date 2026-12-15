/**
 * @vitest-environment jsdom
 *
 * The settings page is the tab's first page (opened straight from a link or bookmark), so there is
 * no entry before it. Discard on a Back must still leave the page usable and the next edit's Back
 * guarded (Yeraze/meshmonitor#6798 known open bug). Its own file: jsdom's history starts at length 1.
 */
import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import LeaveGuard from '../LeaveGuard';

function Page() {
  const [edited, setEdited] = useState(true);
  const pending = edited
    ? { scope: '/s', title: 'Send over MQTT (no radio)', changes: ['Short name'], discard: () => setEdited(false) }
    : null;
  return (
    <>
      <button type="button" onClick={() => setEdited(true)}>edit</button>
      <LeaveGuard base="/s" pending={pending} />
    </>
  );
}

const back = () => act(async () => {
  window.history.back();
  await new Promise((r) => setTimeout(r, 50));
});

describe('leave guard on the tab\'s first page', () => {
  it('Discard on Back keeps the page, and the next edit\'s Back asks again', async () => {
    expect(window.history.length).toBe(1);
    window.history.replaceState(null, '', '/s');
    window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/s" element={<Page />} />
        </Routes>
      </BrowserRouter>,
    );
    await waitFor(() => expect(window.history.length).toBe(2));

    await back();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /discard/i }));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.pathname).toBe('/s');

    fireEvent.click(screen.getByRole('button', { name: 'edit' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await back();
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });
});
