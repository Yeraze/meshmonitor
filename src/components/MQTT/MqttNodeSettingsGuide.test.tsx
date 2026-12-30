/**
 * @vitest-environment jsdom
 *
 * Guide at the top of a Meshtastic node's MQTT Module settings.
 * The global react-i18next mock returns the raw key (or the default).
 */
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MqttNodeSettingsGuide } from './MqttNodeSettingsGuide';
import { MQTT_NODE_SETTINGS_URL, MQTT_WHICH_SETUP_URL } from '../../utils/mqttProxyLink';

describe('MqttNodeSettingsGuide', () => {
  it('says these are the radio\'s own settings and points at the other MQTT settings', () => {
    render(<MqttNodeSettingsGuide />);
    const note = screen.getByTestId('mqtt-node-settings-guide');
    expect(note).toHaveAttribute('role', 'note');
    expect(note.textContent).toMatch(/node_guide_title|radio's own MQTT settings/);
    expect(note.textContent).toMatch(/node_guide_direct|logs into the broker by itself/);
    expect(note.textContent).toMatch(/node_guide_elsewhere|Downlink Enabled/);
    expect(screen.getByTestId('mqtt-node-settings-guide-proxy').textContent).toMatch(/node_guide_proxy|proxy login/);
  });

  it('links to "Which setup" and the per-setting reference, in a new tab', () => {
    render(<MqttNodeSettingsGuide />);
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([MQTT_WHICH_SETUP_URL, MQTT_NODE_SETTINGS_URL]);
    for (const a of links) {
      expect(a).toHaveAttribute('target', '_blank');
      expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    }
    expect(MQTT_WHICH_SETUP_URL).toBe('https://meshmonitor.org/features/mqtt-setups#which-setup');
    expect(MQTT_NODE_SETTINGS_URL).toBe('https://meshmonitor.org/features/device#mqtt-settings-map');
  });

  it('skips the log-in-by-itself paragraph for a node with no network of its own', () => {
    render(<MqttNodeSettingsGuide noOwnNetwork />);
    expect(screen.queryByTestId('mqtt-node-settings-guide-direct')).toBeNull();
    expect(screen.getByTestId('mqtt-node-settings-guide-proxy')).toBeInTheDocument();
    expect(screen.getByTestId('mqtt-node-settings-guide').textContent).toMatch(/node_guide_elsewhere|Downlink Enabled/);
  });
});
