/**
 * In MeshMonitor › Send over MQTT (no radio) (#4305): Classic's
 * MqttNativeSendSection, mounted unchanged on a broker or bridge source. It
 * loads and saves through Classic's `/api/sources/:id/mqtt/native` route;
 * changing it needs `sources` write (the section's `canWrite`). Saving never
 * sends: the NodeInfo announce is timed from the database, so a save only
 * runs its due check.
 */
import { MqttNativeSendSection } from '../../../components/settings/MqttNativeSendSection';
import { useAuth } from '../../../contexts/AuthContext';
import { appBasename } from '../../../init';
import type { CategoryProps } from '../categories';
import '../../../styles/settings.css';

export default function MqttNativeSendCategory({ sourceId }: CategoryProps) {
  const { hasPermission } = useAuth();
  return <MqttNativeSendSection baseUrl={appBasename} sourceId={sourceId} canWrite={hasPermission('sources', 'write')} />;
}
