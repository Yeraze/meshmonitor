/**
 * @vitest-environment jsdom
 *
 * You pages for a signed-out viewer and a redirect (#6365 U29, U30, U40):
 * Sign-in & security and Change password say to sign in, with Login; the old
 * MeshCore Messaging preferences URL lands on a page the viewer can open; the
 * You sidebar's avatar is the user icon, not letters.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import SecurityPage from '../SecurityPage';
import ChangePasswordPage from '../ChangePasswordPage';
import ApiTokenPage from '../ApiTokenPage';
import NotificationsPage from '../NotificationsPage';
import { renderAccount } from './accountHarness';
import { renderPrefs } from '../preferences/__tests__/prefsHarness';

const SIGN_IN = 'Log in to manage your password, two-factor authentication, passkeys and API token.';
const pages = (
  <Routes>
    <Route path="/you/security" element={<SecurityPage />} />
    <Route path="/you/password" element={<ChangePasswordPage />} />
  </Routes>
);

describe('signed out (U29)', () => {
  it.each(['/you/security', '/you/password'])('%s says to sign in, and Login opens the sign-in dialog', async (route) => {
    renderAccount(pages, route, { anonymous: true });
    expect(await screen.findByText(SIGN_IN)).toBeInTheDocument();
    const main = screen.getByText(SIGN_IN).parentElement!;
    fireEvent.click(within(main).getByRole('button', { name: 'Login' }));
    expect(await screen.findByRole('dialog', { name: 'Login' })).toBeInTheDocument();
  });

  it('a signed-in viewer does not get the note', async () => {
    renderAccount(pages, '/you/security');
    expect(await screen.findByRole('link', { name: 'Change Password' })).toBeInTheDocument();
    expect(screen.queryByText(SIGN_IN)).toBeNull();
  });
});

describe('API Token and Notifications signed out', () => {
  const youPages = (
    <Routes>
      <Route path="/you/token" element={<ApiTokenPage />} />
      <Route path="/you/notifications" element={<NotificationsPage />} />
    </Routes>
  );
  const requested = (part: string) => vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes(part));

  it.each([
    ['/you/token', 'Log in to see and manage your API token.', '/api/token'],
    ['/you/notifications', 'Log in to get push notifications in this browser.', '/api/push/'],
  ])('%s says to sign in, offers Login, and asks the server nothing', async (route, text, api) => {
    renderAccount(youPages, route, { anonymous: true });
    expect(await screen.findByText(text)).toBeInTheDocument();
    const card = screen.getByText(text).parentElement!;
    fireEvent.click(within(card).getByRole('button', { name: 'Login' }));
    expect(await screen.findByRole('dialog', { name: 'Login' })).toBeInTheDocument();
    // No Generate, no device switches, and no request that can only fail (no error toast).
    expect(screen.queryByRole('button', { name: /Generate/ })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(requested(api)).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a signed-in viewer gets the token page, not the note', async () => {
    renderAccount(youPages, '/you/token');
    await waitFor(() => expect(requested('/api/token')).toBe(true));
    expect(screen.queryByText('Log in to see and manage your API token.')).toBeNull();
  });
});

describe('the You sidebar avatar (U40)', () => {
  it('a guest sees the user icon, not "YO"', async () => {
    renderAccount(pages, '/you/security', { anonymous: true });
    const side = await screen.findByRole('complementary', { name: 'You' });
    const avatar = side.querySelector('[aria-hidden="true"]')!;
    expect(avatar.textContent).toBe('');
    expect(avatar.querySelector('svg')).not.toBeNull();
  });

  it('a signed-in user keeps their initials', async () => {
    renderAccount(pages, '/you/security');
    const side = await screen.findByRole('complementary', { name: 'You' });
    expect(side.querySelector('[aria-hidden="true"]')!.textContent).toBe('AO');
  });
});

describe('/preferences/meshcore-messaging (U30)', () => {
  const where = () => screen.getByTestId('where').textContent;

  it('an admin lands on Server › General, where MeshCore Messaging lives', async () => {
    renderPrefs('/preferences/meshcore-messaging');
    await waitFor(() => expect(where()).toBe('/server/general'));
  });

  it.each([
    ['a reader', { permissions: { global: {}, bySource: {} } }],
    ['a guest', { anonymous: true }],
  ])('%s lands on Preferences', async (_who, opts) => {
    renderPrefs('/preferences/meshcore-messaging', opts);
    await waitFor(() => expect(where()).toBe('/preferences/appearance'));
  });
});
