import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MeshCoreActions } from './hooks/useMeshCore';
import { COMPANION_CMD_FIRMWARE_MIN } from './MeshCoreMultiAcksSection';
import { FactoryResetWipeList } from '../shared/config/FactoryResetWipeList';
import { DangerZone, DangerZoneActions, DangerZoneButton } from '../shared/config/DangerZone';
import { ConfirmDialog } from '../shared/automation/ConfirmDialog';
import { TypedConfirmDialog } from '../common/TypedConfirmDialog';
import styles from './MeshCoreDeviceManagement.module.css';
import type { DeviceManagementCapabilities } from './deviceManagementCapabilities';

interface Props {
  actions: Pick<
    MeshCoreActions,
    'rebootDevice' | 'factoryReset'
  > & Partial<Pick<MeshCoreActions, 'powerOffDevice'>>;
  deviceName?: string;
  publicKey?: string;
  capabilities: DeviceManagementCapabilities;
  /** Admin only: the server enforces `requireAdmin` on factory reset and power-off. */
  isAdmin: boolean;
  isCompanion: boolean;
  firmwareVer?: number;
  /** The source reaches the device over TCP / WiFi. */
  overNetwork: boolean;
  /** "Back up first" in the factory reset dialog: reads the private key in the Security section. */
  onBackupKey: () => void;
  /** Fired after a successful power-off or reboot, so the parent can refresh. */
  onDeviceChanged?: () => void;
}

/**
 * Danger-zone device management: reboot, power off and (Companion)
 * factory reset. Key backup and restore are in MeshCoreSecuritySection. Shared by the Companion and the Repeater: the
 * parent passes the capabilities its device offers.
 *
 * Every destructive action confirms in an in-app dialog (#5830). Power-off
 * and factory reset need the device name typed. The hook sends
 * `confirm: true` for the server's DANGER_CONFIRM_REQUIRED check, so these
 * dialogs are the only guard.
 */
export const MeshCoreDeviceManagement: React.FC<Props> = ({
  actions,
  deviceName,
  publicKey,
  capabilities,
  isAdmin,
  isCompanion,
  firmwareVer,
  overNetwork,
  onBackupKey,
  onDeviceChanged,
}) => {
  const { t } = useTranslation();
  const [rebooting, setRebooting] = useState(false);
  const [rebootConfirmOpen, setRebootConfirmOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [powerOffOpen, setPowerOffOpen] = useState(false);
  const [poweringOff, setPoweringOff] = useState(false);

  // Companion firmware before v7 has no factory-reset command.
  const firmwareTooOld = typeof firmwareVer === 'number' && firmwareVer < COMPANION_CMD_FIRMWARE_MIN;
  const resetBlockedReason = !isCompanion
    ? t('meshcore.factory_reset.blocked_not_companion', 'Factory reset works on a Companion only.')
    : firmwareTooOld
      ? t('meshcore.factory_reset.blocked_firmware', 'Needs Companion firmware version {{min}} or later.', { min: COMPANION_CMD_FIRMWARE_MIN })
      : undefined;
  // The typed word: the device name, or a public-key prefix when it has none.
  const typedWord = (deviceName ?? '').trim() || (publicKey ?? '').slice(0, 8);
  const shownName = deviceName || typedWord;

  const handleFactoryReset = async () => {
    setResetting(true);
    try {
      await actions.factoryReset({ confirm: true });
    } finally {
      setResetting(false);
      setResetOpen(false);
    }
  };

  const handleReboot = async () => {
    setRebootConfirmOpen(false);
    setRebooting(true);
    try {
      const ok = await actions.rebootDevice({ confirm: true });
      if (ok) onDeviceChanged?.();
    } finally {
      setRebooting(false);
    }
  };

  const handlePowerOff = async () => {
    if (!actions.powerOffDevice) return;
    setPoweringOff(true);
    try {
      const ok = await actions.powerOffDevice({ confirm: true });
      if (ok) onDeviceChanged?.();
    } finally {
      setPoweringOff(false);
      setPowerOffOpen(false);
    }
  };

  const showPowerOff = capabilities.powerOff && isAdmin && !!actions.powerOffDevice;

  return (
    // The id wraps the whole zone so the section filter hides all of it.
    <div id="meshcore-device-management">
      <DangerZone>
        <DangerZoneActions>
          {capabilities.reboot && (
            <DangerZoneButton
              onClick={() => setRebootConfirmOpen(true)}
              disabled={rebooting}
              title={capabilities.reasons?.reboot}
              data-testid="meshcore-reboot-button"
            >
              {rebooting
                ? t('meshcore.config.rebooting', 'Rebooting…')
                : t('meshcore.config.reboot_button', 'Reboot Device')}
            </DangerZoneButton>
          )}

          {showPowerOff && (
            <DangerZoneButton
              onClick={() => setPowerOffOpen(true)}
              disabled={poweringOff || typedWord === ''}
              title={capabilities.reasons?.powerOff}
              data-testid="meshcore-power-off-button"
            >
              {t('device_actions.shutdown.button', 'Shut down')}
            </DangerZoneButton>
          )}

          {capabilities.factoryReset && isAdmin && (
            <DangerZoneButton
              onClick={() => setResetOpen(true)}
              disabled={resetting || resetBlockedReason !== undefined || typedWord === ''}
              title={resetBlockedReason}
              data-testid="meshcore-factory-reset-button"
            >
              {t('meshcore.factory_reset.button', 'Factory Reset')}
            </DangerZoneButton>
          )}
        </DangerZoneActions>

        {rebootConfirmOpen && (
          <ConfirmDialog
            title={t('meshcore.config.reboot_dialog_title', 'Reboot the device?')}
            message={t('meshcore.config.reboot_dialog_message', {
              name: deviceName ?? t('meshcore.config.this_device', 'this device'),
              defaultValue: '{{name}} disconnects and restarts.',
            })}
            confirmLabel={t('meshcore.config.reboot_button', 'Reboot Device')}
            cancelLabel={t('common.cancel', 'Cancel')}
            onConfirm={() => { void handleReboot(); }}
            onCancel={() => setRebootConfirmOpen(false)}
          />
        )}

        <TypedConfirmDialog
          isOpen={powerOffOpen}
          title={t('meshcore.config.power_off_dialog_title', 'Power off {{name}}?', { name: shownName })}
          confirmWord={typedWord}
          confirmLabel={t('device_actions.shutdown.confirm_label', 'Shut down')}
          danger
          busy={poweringOff}
          onConfirm={() => { void handlePowerOff(); }}
          onCancel={() => setPowerOffOpen(false)}
        >
          <p>
            {t('meshcore.config.power_off_dialog_body', {
              name: shownName,
              defaultValue: '{{name}} powers off and leaves the mesh. It stays off until someone power-cycles it.',
            })}
          </p>
        </TypedConfirmDialog>

        <TypedConfirmDialog
          isOpen={resetOpen}
          title={t('meshcore.factory_reset.dialog_title', 'Factory reset this device?')}
          confirmWord={typedWord}
          confirmLabel={t('meshcore.factory_reset.confirm_label', 'Factory Reset')}
          danger
          busy={resetting}
          onConfirm={() => { void handleFactoryReset(); }}
          onCancel={() => setResetOpen(false)}
        >
          <p>
            {t('meshcore.factory_reset.dialog_body', {
              name: shownName,
              defaultValue: '{{name}} erases its own storage and restarts. This cannot be undone.',
            })}
          </p>
          {/* MeshCore wording: the default lines describe a Meshtastic node
              (LoRa region "unset", admin keys, NVS) (#4173 review L27). */}
          <FactoryResetWipeList
            items={['settings', 'channels', 'contacts', 'network', 'identity']}
            labels={{
              settings: t('meshcore.factory_reset.wipes_settings', 'All device settings: name, radio and TX power (back to firmware defaults), location and Bluetooth PIN'),
              channels: t('meshcore.factory_reset.wipes_channels', 'All channels and their secrets, and the region scope keys'),
              identity: t('meshcore.factory_reset.wipes_identity', 'The private key that is this device\'s identity'),
            }}
          />
          <p>{t('meshcore.factory_reset.identity_note', 'The device gets a new public key, so other nodes no longer know it by its old one.')}</p>
          {overNetwork && (
            <p className={styles.warnText}>
              {t('meshcore.factory_reset.network_warning', 'This source reaches the device over TCP or WiFi. You may lose network access, because the WiFi credentials are wiped. You then set the device up again over USB or Bluetooth.')}
            </p>
          )}
          <p>
            {t('meshcore.factory_reset.backup_first', 'Back up first:')}{' '}
            <button
              type="button"
              className="btn-link"
              onClick={() => { setResetOpen(false); onBackupKey(); }}
              data-testid="meshcore-factory-reset-backup"
            >
              {t('meshcore.config.export_key_button', 'Backup Private Key')}
            </button>
          </p>
        </TypedConfirmDialog>

      </DangerZone>
    </div>
  );
};
