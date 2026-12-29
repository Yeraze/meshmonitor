/**
 * @vitest-environment jsdom
 *
 * Shared danger zone (#6255 P9 S5): capabilities decide the buttons; power-off
 * is admin-only and needs the device name typed.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MeshCoreDeviceManagement } from './MeshCoreDeviceManagement';
import { companionCapabilities } from './deviceManagementCapabilities';

const REPEATER_CAPS = { reboot: true, powerOff: true, keyExport: true, keyImport: true, factoryReset: false };

function setup(over: Partial<React.ComponentProps<typeof MeshCoreDeviceManagement>> = {}) {
  const actions = {
    rebootDevice: vi.fn().mockResolvedValue(true),
    factoryReset: vi.fn().mockResolvedValue(true),
    powerOffDevice: vi.fn().mockResolvedValue(true),
  };
  render(
    <MeshCoreDeviceManagement
      actions={actions}
      deviceName="Hill Repeater"
      publicKey="abcdef0123456789"
      capabilities={REPEATER_CAPS}
      isAdmin
      isCompanion={false}
      overNetwork={false}
      onBackupKey={vi.fn()}
      {...over}
    />,
  );
  return actions;
}

describe('MeshCoreDeviceManagement', () => {
  it('Repeater: no factory reset; reboot and power-off are there', () => {
    setup();
    expect(screen.getByTestId('meshcore-reboot-button')).toBeTruthy();
    expect(screen.getByTestId('meshcore-power-off-button')).toBeTruthy();
    expect(screen.queryByTestId('meshcore-factory-reset-button')).toBeNull();
  });

  it('hides power-off from a non-admin', () => {
    setup({ isAdmin: false });
    expect(screen.queryByTestId('meshcore-power-off-button')).toBeNull();
    expect(screen.getByTestId('meshcore-reboot-button')).toBeTruthy();
  });

  it('hides actions the firmware lacks', () => {
    setup({ capabilities: { ...REPEATER_CAPS, powerOff: false } });
    expect(screen.queryByTestId('meshcore-power-off-button')).toBeNull();
  });

  it('power-off sends only after the device name is typed', async () => {
    const actions = setup();
    fireEvent.click(screen.getByTestId('meshcore-power-off-button'));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'device_actions.shutdown.confirm_label' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'hill repeater' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Hill Repeater' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(actions.powerOffDevice).toHaveBeenCalledWith({ confirm: true }));
  });

  it('Companion power-off needs protocol 14 or later', () => {
    expect(companionCapabilities(13).powerOff).toBe(false);
    expect(companionCapabilities(14).powerOff).toBe(true);
    expect(companionCapabilities(undefined).powerOff).toBe(false);
  });

  it('factory reset lists MeshCore wording and closes with an icon, not "×" (#4173 review L27)', async () => {
    setup({ isCompanion: true, firmwareVer: 8, capabilities: companionCapabilities(8) });
    fireEvent.click(screen.getByTestId('meshcore-factory-reset-button'));
    const dialog = await screen.findByRole('dialog');
    for (const key of [
      'meshcore.factory_reset.wipes_settings',
      'meshcore.factory_reset.wipes_channels',
      'meshcore.factory_reset.wipes_identity',
      'meshcore.factory_reset.wipes_contacts',
    ]) {
      expect(within(dialog).getByText(key)).toBeTruthy();
    }
    // The Meshtastic lines (LoRa region, admin keys, NVS) are not shown.
    expect(within(dialog).queryByText('device_actions.reset_wipes_settings')).toBeNull();
    expect(within(dialog).queryByText('device_actions.reset_wipes_channels')).toBeNull();
    expect(within(dialog).queryByText('device_actions.reset_wipes_identity')).toBeNull();
    const close = within(dialog).getByRole('button', { name: 'Close dialog' });
    expect(close.textContent).not.toContain('×');
    expect(close.querySelector('svg, [data-ui-icon], span')).not.toBeNull();
  });
});
