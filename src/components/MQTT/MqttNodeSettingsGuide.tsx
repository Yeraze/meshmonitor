/**
 * Guide at the top of a Meshtastic node's MQTT Module settings: these are the
 * radio's own settings, the two other places MQTT is set (per-channel Uplink /
 * Downlink, LoRa OK to MQTT / Ignore MQTT), and links to "Which setup do I
 * need?" and the per-setting reference on the docs site.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import { MQTT_NODE_SETTINGS_URL, MQTT_WHICH_SETUP_URL } from '../../utils/mqttProxyLink';
import styles from './MqttNodeSettingsGuide.module.css';

interface MqttNodeSettingsGuideProps {
  /**
   * The node has no WiFi or Ethernet of its own (reached through a serial/BLE
   * bridge), so it can't log in by itself: skip that paragraph.
   */
  noOwnNetwork?: boolean;
}

export const MqttNodeSettingsGuide: React.FC<MqttNodeSettingsGuideProps> = ({ noOwnNetwork = false }) => {
  const { t } = useTranslation();
  return (
    <div className={styles.guide} role="note" data-testid="mqtt-node-settings-guide">
      <h4 className={styles.title}>
        <UiIcon name="info" size={16} />
        {t('mqtt_config.node_guide_title', "These are the radio's own MQTT settings")}
      </h4>
      {!noOwnNetwork && (
        <p data-testid="mqtt-node-settings-guide-direct">
          {t(
            'mqtt_config.node_guide_direct',
            "With Proxy to Client off, the radio logs into the broker by itself over its WiFi or Ethernet. MeshMonitor doesn't connect to the broker, so this is not a bridge. Get the address, login and root topic from the broker's operator.",
          )}
        </p>
      )}
      <p>
        {t(
          'mqtt_config.node_guide_elsewhere',
          'Two more places decide what reaches MQTT: Uplink Enabled and Downlink Enabled on each channel (Channels Configuration), and OK to MQTT and Ignore MQTT (LoRa Radio Configuration). Leave Downlink off unless the broker\'s operator asks for it: it makes this radio transmit broker traffic over the air.',
        )}
      </p>
      <div className={styles.links}>
        <a href={MQTT_WHICH_SETUP_URL} target="_blank" rel="noopener noreferrer">
          {t('mqtt_config.node_guide_which_setup', 'Which MQTT setup do I need?')}
        </a>
        <span aria-hidden="true">·</span>
        <a href={MQTT_NODE_SETTINGS_URL} target="_blank" rel="noopener noreferrer">
          {t('mqtt_config.node_guide_each_setting', 'What each MQTT setting does')}
        </a>
      </div>
    </div>
  );
};

export default MqttNodeSettingsGuide;
