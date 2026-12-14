/**
 * @vitest-environment jsdom
 *
 * The sign-in hooks say when an error is an expired session, so a caller doesn't have to
 * recognise it by its words (Yeraze/meshmonitor#6798 known open bug).
 */
import { describe, it, expect, vi } from 'vitest';
import type { FormEvent } from 'react';
import { act, renderHook } from '@testing-library/react';
import { ApiError } from '../../services/api';

const auth = vi.hoisted(() => ({ login: vi.fn(), verifyMfa: vi.fn(), loginWithOIDC: vi.fn(), loginWithPasskey: vi.fn(), recoverWithCode: vi.fn() }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

import { isSessionExpiredError, usePasskeySignIn, useRecoveryCodeSignIn, useSignIn } from './useSignIn';

const csrf = () => new ApiError('CSRF token missing', 403, { code: 'CSRF_TOKEN_MISSING' });
const submit = { preventDefault: () => {} } as unknown as FormEvent;

describe('an expired session', () => {
  it('isSessionExpiredError tells a stale CSRF 403 from other errors', () => {
    expect(isSessionExpiredError(csrf())).toBe(true);
    expect(isSessionExpiredError(new ApiError('Forbidden', 403))).toBe(false);
    expect(isSessionExpiredError(new ApiError('Unauthorized', 401))).toBe(false);
    expect(isSessionExpiredError(new Error('x'))).toBe(false);
  });

  it('a password sign-in refused with a stale CSRF token is flagged expired; a wrong password is not', async () => {
    const { result } = renderHook(() => useSignIn());
    auth.login.mockRejectedValueOnce(csrf());
    await act(async () => { await result.current.submitPassword(submit); });
    expect(result.current.errorExpired).toBe(true);
    auth.login.mockRejectedValueOnce(new ApiError('Invalid', 401));
    await act(async () => { await result.current.submitPassword(submit); });
    expect(result.current.errorExpired).toBe(false);
  });

  it('a passkey sign-in passes the expired flag with its message', async () => {
    const onError = vi.fn();
    const { result } = renderHook(() => usePasskeySignIn(onError));
    auth.loginWithPasskey.mockRejectedValueOnce(csrf());
    await act(async () => { await result.current.signIn(); });
    expect(onError).toHaveBeenLastCalledWith(expect.any(String), true);
  });

  it('a two-factor code refused with a stale CSRF token says the session expired; a wrong code does not', async () => {
    const { result } = renderHook(() => useSignIn());
    auth.verifyMfa.mockRejectedValueOnce(csrf());
    await act(async () => { await result.current.submitMfa(submit); });
    expect(result.current.error).toBe('auth.session_expired');
    expect(result.current.errorExpired).toBe(true);
    auth.verifyMfa.mockRejectedValueOnce(new ApiError('Invalid', 401));
    await act(async () => { await result.current.submitMfa(submit); });
    expect(result.current.error).toBe('mfa.invalid_code');
    expect(result.current.errorExpired).toBe(false);
  });

  it('a recovery code refused with a stale CSRF token says the session expired; a wrong code does not', async () => {
    const { result } = renderHook(() => useRecoveryCodeSignIn());
    auth.recoverWithCode.mockRejectedValueOnce(csrf());
    await act(async () => { await result.current.submit(submit); });
    expect(result.current.error).toBe('auth.session_expired');
    expect(result.current.errorExpired).toBe(true);
    auth.recoverWithCode.mockRejectedValueOnce(new ApiError('Invalid', 401));
    await act(async () => { await result.current.submit(submit); });
    expect(result.current.error).toBe('passkey_only.recover_failed');
    expect(result.current.errorExpired).toBe(false);
  });
});
