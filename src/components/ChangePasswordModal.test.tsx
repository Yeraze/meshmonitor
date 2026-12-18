/**
 * @vitest-environment jsdom
 *
 * The forced new-password step after a passkey recovery-code sign-in
 * (#5841 PR 3): no current-password field, and no way to dismiss it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import en from '../../public/locales/en.json';
import ChangePasswordModal from './ChangePasswordModal';

const post = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({ default: { post } }));

describe('ChangePasswordModal', () => {
  beforeEach(() => {
    post.mockReset().mockResolvedValue({ success: true });
  });
  // Console spies are restored even when a test fails part-way.
  afterEach(() => vi.restoreAllMocks());

  it('forced: asks only for the new password and cannot be dismissed', async () => {
    const onClose = vi.fn();
    render(<ChangePasswordModal isOpen forced onClose={onClose} />);

    expect(screen.getByText('change_password.forced_title')).toBeInTheDocument();
    expect(screen.queryByLabelText('change_password.current_password')).toBeNull();
    expect(screen.queryByText('common.cancel')).toBeNull();
    expect(screen.queryByLabelText('Close dialog')).toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('presentation'));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('change_password.new_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.change(screen.getByLabelText('change_password.confirm_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'change_password.title' }));
    const confirm = screen.getByRole('dialog', { name: 'change_password.confirm_title' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'change_password.title' }));

    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/auth/change-password', { newPassword: 'brand-new-pass' }));
    expect(await screen.findByText('change_password.success')).toBeInTheDocument();
  });

  it('normal: still needs the current password and can be cancelled', () => {
    const onClose = vi.fn();
    render(<ChangePasswordModal isOpen onClose={onClose} />);
    expect(screen.getByLabelText('change_password.current_password')).toBeInTheDocument();
    expect(screen.getByLabelText('Close dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByText('common.cancel'));
    expect(onClose).toHaveBeenCalled();
  });

  // #6652: a password change revokes the user's API tokens, so the form
  // asks first and sends nothing when the user backs out.
  it('warns that API tokens will be revoked and sends nothing on cancel', () => {
    expect((en as Record<string, string>)['change_password.revokes_tokens_warning'])
      .toContain('This will revoke any existing API tokens');

    render(<ChangePasswordModal isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('change_password.current_password'), { target: { value: 'old-password-1' } });
    fireEvent.change(screen.getByLabelText('change_password.new_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.change(screen.getByLabelText('change_password.confirm_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'change_password.title' }));

    const confirm = screen.getByRole('dialog', { name: 'change_password.confirm_title' });
    expect(within(confirm).getByText('change_password.revokes_tokens_warning')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();

    fireEvent.click(within(confirm).getByRole('button', { name: 'common.cancel' }));
    expect(screen.queryByRole('dialog', { name: 'change_password.confirm_title' })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('shows the server\'s reason when the change is refused (wrong current password)', async () => {
    const { ApiError } = await vi.importActual<typeof import('../services/api')>('../services/api');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    post.mockRejectedValue(new ApiError('Current password is incorrect', 400, { body: { error: 'Current password is incorrect' } }));
    render(<ChangePasswordModal isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('change_password.current_password'), { target: { value: 'wrong-password' } });
    fireEvent.change(screen.getByLabelText('change_password.new_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.change(screen.getByLabelText('change_password.confirm_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'change_password.title' }));
    const confirm = screen.getByRole('dialog', { name: 'change_password.confirm_title' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'change_password.title' }));

    expect(await screen.findByText('Current password is incorrect')).toBeInTheDocument();
  });

  it('falls back to the generic failure when the server gives no reason', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    post.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<ChangePasswordModal isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('change_password.current_password'), { target: { value: 'old-password-1' } });
    fireEvent.change(screen.getByLabelText('change_password.new_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.change(screen.getByLabelText('change_password.confirm_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'change_password.title' }));
    const confirm = screen.getByRole('dialog', { name: 'change_password.confirm_title' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'change_password.title' }));

    expect(await screen.findByText('change_password.failed')).toBeInTheDocument();
  });

  it.each([
    ['a non-JSON error body (ApiService substitutes "Request failed")', 400, 'Request failed'],
    ['a server error (5xx)', 500, 'Internal error: db locked at /data/x.db'],
  ])('shows the translated failure, not the server text, for %s', async (_label, status, reason) => {
    const { ApiError } = await vi.importActual<typeof import('../services/api')>('../services/api');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    post.mockRejectedValue(new ApiError(reason, status, { body: { error: reason } }));
    render(<ChangePasswordModal isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('change_password.current_password'), { target: { value: 'old-password-1' } });
    fireEvent.change(screen.getByLabelText('change_password.new_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.change(screen.getByLabelText('change_password.confirm_password'), { target: { value: 'brand-new-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'change_password.title' }));
    const confirm = screen.getByRole('dialog', { name: 'change_password.confirm_title' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'change_password.title' }));

    expect(await screen.findByText('change_password.failed')).toBeInTheDocument();
    expect(screen.queryByText(reason)).toBeNull();
  });
});
