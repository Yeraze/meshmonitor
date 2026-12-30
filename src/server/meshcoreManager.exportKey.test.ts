/**
 * Private key export on a firmware build that has it turned off (#6964).
 */
import { describe, it, expect, vi } from 'vitest';
import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';

function makeManager(response: { success: boolean; error?: string; data?: unknown }) {
  const manager = new MeshCoreManager('src-1');
  Object.assign(manager, {
    deviceType: MeshCoreDeviceType.COMPANION,
    connected: true,
    sendBridgeCommand: vi.fn().mockResolvedValue({ id: '1', ...response }),
  });
  return manager;
}

describe('MeshCoreManager.exportPrivateKey', () => {
  it('names the cause for a caller that asks, and returns null for the others', async () => {
    const manager = makeManager({ success: false, error: 'disabled' });
    await expect(manager.exportPrivateKey({ reportDisabled: true })).rejects.toMatchObject({ code: 'FIRMWARE_UNSUPPORTED' });
    await expect(manager.exportPrivateKey()).resolves.toBeNull();
  });

  it('returns null for any other failure', async () => {
    const manager = makeManager({ success: false, error: 'timeout' });
    await expect(manager.exportPrivateKey({ reportDisabled: true })).resolves.toBeNull();
  });

  it('returns the key', async () => {
    const hex = 'ab'.repeat(64);
    const manager = makeManager({ success: true, data: { private_key: hex } });
    await expect(manager.exportPrivateKey({ reportDisabled: true })).resolves.toBe(hex);
  });
});
