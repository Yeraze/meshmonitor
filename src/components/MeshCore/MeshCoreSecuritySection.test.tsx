/**
 * @vitest-environment jsdom
 *
 * Device keys on the MeshCore configuration page (#6964).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ copy: vi.fn() }));
vi.mock('../../hooks/useCopyWithToast', () => ({ useCopyWithToast: () => h.copy }));

import { MeshCoreSecuritySection } from './MeshCoreSecuritySection';
import { useMeshCoreKeyExport } from './useMeshCoreKeyExport';
import { companionCapabilities } from './deviceManagementCapabilities';

const KEY = 'ab'.repeat(64);
const PUB = 'cd'.repeat(32);

type Props = React.ComponentProps<typeof MeshCoreSecuritySection>;

function setup(over: Partial<Props> = {}, exported: string | null = KEY) {
  const actions = {
    exportPrivateKey: vi.fn().mockResolvedValue(exported),
    importPrivateKey: vi.fn().mockResolvedValue(true),
  };
  const Host: React.FC<{ connected?: boolean }> = ({ connected = true }) => {
    const keyExport = useMeshCoreKeyExport(actions.exportPrivateKey, 'src-1', connected);
    return (
      <MeshCoreSecuritySection
        actions={actions}
        keyExport={keyExport}
        deviceName="Hill Repeater"
        publicKey={PUB}
        capabilities={companionCapabilities(8)}
        canManagePrivateKey
        isCompanion
        {...over}
      />
    );
  };
  const view = render(<Host />);
  return { actions, reconnect: (connected: boolean) => view.rerender(<Host connected={connected} />) };
}

const backup = () => screen.getByText('meshcore.config.export_key_button');

describe('MeshCoreSecuritySection', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows only the public key without private key rights', () => {
    setup({ canManagePrivateKey: false });
    expect(screen.getByDisplayValue(PUB)).toBeTruthy();
    expect(screen.queryByText('meshcore.config.export_key_button')).toBeNull();
    expect(screen.queryByTestId('meshcore-import-key-button')).toBeNull();
  });

  it('reads the private key only when asked, and masks it', async () => {
    const { actions } = setup();
    expect(actions.exportPrivateKey).not.toHaveBeenCalled();
    fireEvent.click(backup());
    const field = (await screen.findByDisplayValue(KEY)) as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.click(screen.getByText('channel_key.show'));
    expect(field.type).toBe('text');
  });

  it('says so by the button when the device gives no key', async () => {
    setup({}, null);
    fireEvent.click(backup());
    expect((await screen.findByRole('alert')).textContent).toContain('meshcore.security.read_failed');
  });

  it('offers no restore while there is no name or key to type', () => {
    setup({ deviceName: undefined, publicKey: null });
    expect((screen.getByTestId('meshcore-import-key-button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('forgets the private key when the connection drops', async () => {
    const { reconnect } = setup();
    fireEvent.click(backup());
    await screen.findByDisplayValue(KEY);
    reconnect(false);
    await waitFor(() => expect(screen.queryByDisplayValue(KEY)).toBeNull());
  });

  it('disables what the firmware lacks and says why', () => {
    setup({
      capabilities: {
        ...companionCapabilities(8),
        keyExport: false,
        keyImport: false,
        reasons: { keyExport: 'needs 1.8.0' },
      },
    });
    const button = backup() as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('needs 1.8.0');
    expect((screen.getByTestId('meshcore-import-key-button') as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([true, false])('restore needs the device name typed (companion: %s)', async (isCompanion) => {
    const { actions } = setup({ isCompanion });
    fireEvent.click(screen.getByTestId('meshcore-import-key-button'));
    const input = screen.getByLabelText('meshcore.config.import_key_input');
    fireEvent.change(input, { target: { value: 'nope' } });
    fireEvent.click(screen.getByText('meshcore.config.import_key_confirm_button'));
    expect(screen.getByRole('alert').textContent).toBe('meshcore.config.import_key_invalid');

    fireEvent.change(input, { target: { value: KEY } });
    fireEvent.click(screen.getByText('meshcore.config.import_key_confirm_button'));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'meshcore.config.import_key_confirm_button' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Hill Repeater' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(actions.importPrivateKey).toHaveBeenCalledWith(KEY, { confirm: true }));
  });
});
