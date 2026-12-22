/**
 * @vitest-environment jsdom
 *
 * The API token and two-factor backup-code copy buttons say "copied" only
 * once the clipboard took the text, and say it failed otherwise (#6365).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../ToastContainer', () => ({ useToast: () => toast }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ refreshAuth: vi.fn() }) }));
vi.mock('../../services/api', () => ({
  default: {
    get: vi.fn().mockResolvedValue({ hasToken: false, token: null, enabled: false }),
    post: vi.fn().mockResolvedValue({ qrCodeDataUrl: 'data:', secret: 'S', backupCodes: ['a1', 'b2'] }),
    delete: vi.fn(),
  },
}));

import { useApiToken } from './useApiToken';
import { useMfa } from './useMfa';

const writeText = vi.fn<(text: string) => Promise<void>>();
const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

beforeEach(() => {
  toast.showToast.mockReset();
  writeText.mockReset();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  if (original) Object.defineProperty(navigator, 'clipboard', original);
  else delete (navigator as { clipboard?: unknown }).clipboard;
});

describe('useApiToken copy', () => {
  it('says copied once the clipboard write resolves', async () => {
    writeText.mockResolvedValue(undefined);
    const { result } = renderHook(() => useApiToken());
    await act(async () => { await result.current.copy('mm_token'); });
    expect(writeText).toHaveBeenCalledWith('mm_token');
    expect(toast.showToast).toHaveBeenCalledWith('api_token.copied', 'success');
  });

  it('says it failed when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const { result } = renderHook(() => useApiToken());
    await act(async () => { await result.current.copy('mm_token'); });
    expect(toast.showToast).not.toHaveBeenCalledWith('api_token.copied', 'success');
    expect(toast.showToast).toHaveBeenCalledWith('workspace.tools.copy_failed', 'error');
  });
});

describe('useMfa copyBackupCodes', () => {
  async function withSetup() {
    const { result } = renderHook(() => useMfa());
    await act(async () => { await result.current.startSetup(); });
    expect(result.current.setupData?.backupCodes).toEqual(['a1', 'b2']);
    return result;
  }

  it('says copied and marks the codes copied once the clipboard write resolves', async () => {
    writeText.mockResolvedValue(undefined);
    const result = await withSetup();
    await act(async () => { await result.current.copyBackupCodes(); });
    expect(writeText).toHaveBeenCalledWith('a1\nb2');
    expect(toast.showToast).toHaveBeenCalledWith('mfa.backup_codes_copied', 'success');
    expect(result.current.backupCodesCopied).toBe(true);
  });

  it('says it failed, and does not mark the codes copied, when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const result = await withSetup();
    await act(async () => { await result.current.copyBackupCodes(); });
    expect(toast.showToast).not.toHaveBeenCalledWith('mfa.backup_codes_copied', 'success');
    expect(toast.showToast).toHaveBeenCalledWith('workspace.tools.copy_failed', 'error');
    expect(result.current.backupCodesCopied).toBe(false);
  });
});
