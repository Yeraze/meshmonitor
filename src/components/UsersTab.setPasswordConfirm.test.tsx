/**
 * @vitest-environment jsdom
 *
 * #6652: an admin-set password revokes the user's API tokens and sessions, so
 * the Set Password form asks for confirmation (with that warning) before it
 * sends the request, and sends nothing when the admin cancels.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import en from '../../public/locales/en.json';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  return createReactI18nextMock(undefined, {
    Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
  });
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    authStatus: {
      authenticated: true,
      user: { id: 1, username: 'admin', isAdmin: true },
      permissions: { global: {}, bySource: {} },
      channelDbPermissions: {},
    },
  }),
}));

vi.mock('./ToastContainer', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../utils/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
vi.mock('../services/api', () => ({
  default: {
    get: (...args: unknown[]) => apiGetMock(...args),
    put: vi.fn().mockResolvedValue({ success: true }),
    post: (...args: unknown[]) => apiPostMock(...args),
    delete: vi.fn(),
  },
}));

import UsersTab from './UsersTab';

beforeEach(() => {
  apiPostMock.mockReset().mockResolvedValue({ success: true });
  apiGetMock.mockReset().mockImplementation(async (url: string) => {
    if (url === '/api/users') {
      return {
        users: [{
          id: 2, username: 'alice', email: null, displayName: 'Alice', authProvider: 'local',
          isAdmin: false, isActive: true, passwordLocked: false, createdAt: 0, lastLoginAt: null,
        }],
      };
    }
    if (url === '/api/sources') return [];
    if (url.includes('/permissions')) return { permissions: {} };
    if (url.includes('channel-database')) return { data: [] };
    if (url.includes('/api/channels/all')) return [];
    return {};
  });
});

async function openSetPasswordAndSubmit() {
  const { container } = render(<UsersTab />);
  fireEvent.click(await screen.findByText(/Alice/));
  fireEvent.click(await screen.findByRole('button', { name: 'users.set_password' }));

  fireEvent.change(container.querySelector('#new-password')!, { target: { value: 'brand-new-pass' } });
  fireEvent.change(container.querySelector('#confirm-password')!, { target: { value: 'brand-new-pass' } });
  const form = container.querySelector('.modal-content') as HTMLElement;
  fireEvent.click(within(form).getByRole('button', { name: 'users.set_password' }));

  return screen.getByRole('dialog', { name: 'users.set_password_confirm_title' });
}

describe('UsersTab set-password confirmation (#6652)', () => {
  it('warns that API tokens will be revoked before sending', async () => {
    expect((en as Record<string, string>)['users.set_password_revokes_tokens_warning'])
      .toContain('This will revoke any existing API tokens');

    const confirm = await openSetPasswordAndSubmit();
    expect(within(confirm).getByText('users.set_password_revokes_tokens_warning')).toBeInTheDocument();
    expect(apiPostMock).not.toHaveBeenCalled();

    fireEvent.click(within(confirm).getByRole('button', { name: 'users.set_password' }));
    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/api/users/2/set-password', { newPassword: 'brand-new-pass' }),
    );
  });

  it('sends nothing when the admin cancels', async () => {
    const confirm = await openSetPasswordAndSubmit();
    fireEvent.click(within(confirm).getByRole('button', { name: 'common.cancel' }));

    expect(screen.queryByRole('dialog', { name: 'users.set_password_confirm_title' })).toBeNull();
    expect(apiPostMock).not.toHaveBeenCalled();
  });
});
