/**
 * The MQTT direction badge's icon and tooltip (#5794), shared by Classic's
 * DashboardSidebar and the Workspace's Devices list (#6365).
 */
import type { TFunction } from 'i18next';
import type { UiIconName } from '../icons';
import type { MqttDirection } from '../../utils/mqttDirection';

/** Icon and default English tooltip for the direction badge (#5794); en.json holds the same text. */
export const MQTT_DIRECTION_TEXT: Record<MqttDirection, { icon: UiIconName; title: string }> = {
  monitor: {
    icon: 'mqttMonitor',
    title: 'Monitor only: receives and stores MQTT traffic. Nothing it receives goes to your nodes or the air.',
  },
  uplink: {
    icon: 'mqttUplink',
    title: 'Uplink: publishes local traffic to the upstream server. Nothing comes back to your nodes.',
  },
  downlink: {
    icon: 'mqttDownlink',
    title:
      'Downlink: hands upstream traffic to your local nodes. A node transmits it only on channels with Downlink Enabled.',
  },
  both: {
    icon: 'mqttUplinkDownlink',
    title:
      'Uplink and downlink: publishes local traffic upstream and hands upstream traffic to your local nodes. A node transmits it only on channels with Downlink Enabled.',
  },
  local: {
    icon: 'mqttLocal',
    title: 'Local only: relays between the nodes and clients connected to this broker. No bridge links it to an upstream server.',
  },
  client_proxy: {
    icon: 'mqttClientProxy',
    title:
      "Client proxy: MeshMonitor logs into MQTT for this node through a linked MQTT source, the way the phone app does. The node transmits broker traffic only on channels with Downlink Enabled.",
  },
};

/** The badge's tooltip in the viewer's language. */
export function mqttDirectionTitle(t: TFunction, direction: MqttDirection, isAdmin: boolean): string {
  let title = t(`source.mqtt_direction.${direction}_title`, MQTT_DIRECTION_TEXT[direction].title);
  // A non-admin may not see every source, so a claim that
  // nothing is linked rests only on the ones they can see.
  if (!isAdmin && (direction === 'monitor' || direction === 'local')) {
    title += ` ${t('source.mqtt_direction.visible_only', 'Based on the sources you can see.')}`;
  }
  return title;
}
