/**
 * @vitest-environment jsdom
 *
 * The leave guard under the app's real router (BrowserRouter): history updates
 * reach React in transitions, so a second Back that lands before the
 * placeholder push has rendered is batched with it and React shows only the
 * page again. The guard still sees that Back (the browser's own history
 * state) and puts the placeholder back while its sheet asks.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom';
import LeaveGuard from '../LeaveGuard';

const discard = vi.fn();
const pending = { scope: '/s', title: 'Send over MQTT (no radio)', changes: ['Short name'], discard };

function Home() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => void navigate('/s')}>open</button>;
}

function renderApp() {
  window.history.replaceState(null, '', '/home');
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  render(
    <BrowserRouter>
      <Routes>
        <Route path="/home" element={<Home />} />
        <Route path="/s" element={<LeaveGuard base="/s" pending={pending} />} />
      </Routes>
    </BrowserRouter>,
  );
}

const stateKey = () => (window.history.state as { key?: string } | null)?.key;

afterEach(() => vi.restoreAllMocks());

describe('leave guard under BrowserRouter', () => {
  it('a second Back batched with the placeholder push still leaves the placeholder on top and the sheet asking', async () => {
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    // The guard puts its placeholder on top of the page.
    await waitFor(() => expect(window.history.length).toBe(3));

    // Back #1: off the placeholder onto the page. Right after the guard pushes its placeholder again,
    // and before React renders that push, Back #2 lands on the page (same task, so the two updates batch).
    const realPush = window.history.pushState.bind(window.history);
    let raced = false;
    let pageState: { key?: string } | null = null;
    const pushes = vi.spyOn(window.history, 'pushState').mockImplementation((data, unused, url) => {
      // The guard pushes again from the page: the browser's state is the page's until this push.
      const page = window.history.state as { key?: string } | null;
      realPush(data, unused, url);
      if (raced) return;
      raced = true;
      pageState = page;
      // The browser is on the page again (its state, its key), as after a Back.
      window.history.replaceState(pageState, '', '/s');
      window.dispatchEvent(new PopStateEvent('popstate', { state: pageState }));
    });
    await act(async () => {
      window.history.back();
      await new Promise((r) => setTimeout(r, 50));
    });

    await screen.findByRole('dialog');
    // The guard saw the batched Back and pushed its placeholder once more: the browser is on a placeholder, not the page.
    await waitFor(() => expect(pushes).toHaveBeenCalledTimes(2));
    expect(pageState?.key).toBeTruthy();
    expect(stateKey()).not.toBe(pageState!.key);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('Discard after a Back lands on the entry before the page', async () => {
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    await waitFor(() => expect(window.history.length).toBeGreaterThan(1));
    await act(async () => {
      window.history.back();
      await new Promise((r) => setTimeout(r, 50));
    });
    const sheet = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(within(sheet).getAllByRole('button').at(-1)!);
      await new Promise((r) => setTimeout(r, 50));
    });
    await waitFor(() => expect(window.location.pathname).toBe('/home'));
  });
});
