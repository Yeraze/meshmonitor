/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({ showToast: vi.fn(), copy: vi.fn() }));
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('../../ToastContainer', () => ({ useToast: () => ({ showToast: h.showToast }) }));
vi.mock('../../../utils/clipboard', () => ({ copyTextToClipboard: h.copy }));

import { CopyPrivateKeyButton, PublicKeyField } from './DeviceKeyFields';

const copyIcon = () => screen.getByRole('button', { name: 'common.copy_to_clipboard' });

describe('device key fields (#6963)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.copy.mockResolvedValue(true);
  });

  it('copies the public key and says so', async () => {
    render(<PublicKeyField id="k" value="PUB" description="d" />);
    await userEvent.click(copyIcon());
    expect(h.copy).toHaveBeenCalledWith('PUB');
    await waitFor(() => expect(h.showToast).toHaveBeenCalledWith('toast.copied_clipboard', 'success'));
  });

  it('says when the copy failed', async () => {
    h.copy.mockResolvedValue(false);
    render(<PublicKeyField id="k" value="PUB" description="d" />);
    await userEvent.click(copyIcon());
    await waitFor(() => expect(h.showToast).toHaveBeenCalledWith('workspace.tools.copy_failed', 'error'));
  });

  it('has no copy button without a key', () => {
    render(<PublicKeyField id="k" value={null} description="d" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByDisplayValue('common.na')).toBeTruthy();
  });

  it('copies the private key only after the confirm', async () => {
    render(<CopyPrivateKeyButton value="PRIV" />);
    await userEvent.click(copyIcon());
    expect(h.copy).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(h.copy).not.toHaveBeenCalled();

    await userEvent.click(copyIcon());
    await userEvent.click(screen.getByRole('button', { name: 'common.copy' }));
    expect(h.copy).toHaveBeenCalledWith('PRIV');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
