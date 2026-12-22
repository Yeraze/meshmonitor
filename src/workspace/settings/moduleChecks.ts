/** Checks today's module sections make before saving, shared by a module's page and the frame's save guard. */
import { measureMeshBeacon } from '../../components/admin-commands/useAdminCommandsState';
import type { DeviceConfigState } from '../../hooks/deviceConfig/useDeviceConfigState';

type BeaconFields = Pick<
  DeviceConfigState,
  'meshBeaconBroadcastMessage' | 'meshBeaconBroadcastOfferChannelName' | 'meshBeaconBroadcastOfferChannelPsk'
>;

/** The device rejects the whole MeshBeacon config, silently, when one of these fields is over its limit. */
export const meshBeaconSizes = (s: BeaconFields) =>
  measureMeshBeacon({
    broadcastMessage: s.meshBeaconBroadcastMessage,
    broadcastOfferChannelName: s.meshBeaconBroadcastOfferChannelName,
    broadcastOfferChannelPsk: s.meshBeaconBroadcastOfferChannelPsk,
  });
