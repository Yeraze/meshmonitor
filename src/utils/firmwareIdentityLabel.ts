/** Text for a node's inferred firmware (#6950), used when it reported no version. */
import type { TFunction } from 'i18next';
import { classifyFirmwareIdentity } from './firmwareIdentity.js';
import type { DeviceInfo } from '../types/device.js';

/** `short` is for table cells. Null when nothing can be said. */
export function firmwareIdentityText(node: DeviceInfo, t: TFunction, short = false): string | null {
  const identity = classifyFirmwareIdentity({
    nodeNum: node.nodeNum,
    publicKey: node.user?.publicKey,
    hasXeddsaSigned: node.hasXeddsaSigned,
  });
  switch (identity) {
    case 'signing':
      return short ? '2.8+' : t('node_details.firmware_signing', '2.8+ (signs packets)');
    case 'v28':
      return short ? '2.8+' : t('node_details.firmware_v28', '2.8+ (key-derived node number)');
    case 'pre28':
      return t('node_details.firmware_pre28', 'Pre-2.8 identity');
    default:
      return null;
  }
}
