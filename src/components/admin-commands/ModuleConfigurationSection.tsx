import React from 'react';
import { useTranslation } from 'react-i18next';
import { PasswordField } from '../shared/config/PasswordField';
import { NumberInput } from '../common/NumberInput';
import { NumberInputScope } from '../common/NumberInputScope';
import { useNumberInputScope } from '../common/numberInputScopeContext';
import { MODEM_PRESET_OPTIONS, REGION_OPTIONS } from '../configuration/constants';
import BroadcastTargetsEditor from '../configuration/BroadcastTargetsEditor';
import statusMessageStyles from '../configuration/StatusMessageConfigSection.module.css';
import takStyles from '../configuration/TAKConfigSection.module.css';
import TAKConfigFields from '../configuration/TAKConfigFields';
import { MeshBeaconByteHint, MeshBeaconNotes } from '../configuration/MeshBeaconHints';
import { NODE_STATUS_MAX_BYTES, truncateToUtf8Bytes, utf8ByteLength } from '../../utils/statusMessage';
import {
  MESH_BEACON_MIN_INTERVAL_SECS,
  MESH_BEACON_MESSAGE_MAX_BYTES,
  MESH_BEACON_OFFER_NAME_MAX_BYTES,
  MESH_BEACON_OFFER_PSK_MAX_BYTES,
  measureMeshBeacon,
  type BroadcastTarget,
} from './useAdminCommandsState';
import type { Channel } from '../../types/device';
import BrokerPresetSelector from '../MQTT/BrokerPresetSelector';
import { MqttRootFinder } from '../MQTT/MqttRootFinder';
import { MqttRootFieldError } from '../MQTT/MqttRootFieldError';
import { isChangedInvalidMqttRoot } from '../../utils/mqttRootTopic';
import { defaultDeviceRegionRoot } from '../MQTT/mqttRootDefaults';
import { useSource } from '../../contexts/SourceContext';
import { applyPresetToDevice, devicePresetDraft, matchDevicePreset } from '../MQTT/brokerPresets';

const MQTT_SAVE_NEEDS_LOAD =
  'Load this node\u2019s MQTT configuration first. Saving without it would replace the node\u2019s MQTT settings with defaults.';

interface ModuleConfigurationSectionProps {
  // CollapsibleSection component (passed from parent)
  CollapsibleSection: React.FC<{
    id: string;
    title: string;
    children: React.ReactNode;
    defaultExpanded?: boolean;
    headerActions?: React.ReactNode;
    className?: string;
    nested?: boolean;
  }>;

  // MQTT Config
  mqttEnabled: boolean;
  mqttAddress: string;
  mqttUsername: string;
  mqttPassword: string;
  mqttEncryptionEnabled: boolean;
  mqttJsonEnabled: boolean;
  mqttRoot: string;
  mqttTlsEnabled: boolean;
  mqttProxyToClientEnabled: boolean;
  mqttMapReportingEnabled: boolean;
  mqttMapPublishIntervalSecs: number;
  mqttMapPositionPrecision: number;
  mqttMapShouldReportLocation: boolean;
  /** Save is blocked until this node's MQTT config is loaded (firmware replaces the struct). */
  mqttLoadedForSelectedNode: boolean;
  /** The root the node reported on load; a changed invalid root blocks Save (#6338). */
  mqttSavedRoot?: string;
  onMQTTConfigChange: (field: string, value: any) => void;
  onSaveMQTTConfig: () => Promise<void>;

  // Neighbor Info Config
  neighborInfoEnabled: boolean;
  neighborInfoUpdateInterval: number;
  neighborInfoTransmitOverLora: boolean;
  onNeighborInfoConfigChange: (field: string, value: any) => void;
  onSaveNeighborInfoConfig: () => Promise<void>;

  // Telemetry Config
  telemetryDeviceUpdateInterval: number;
  telemetryDeviceTelemetryEnabled: boolean;
  telemetryEnvironmentUpdateInterval: number;
  telemetryEnvironmentMeasurementEnabled: boolean;
  telemetryEnvironmentScreenEnabled: boolean;
  telemetryEnvironmentDisplayFahrenheit: boolean;
  telemetryAirQualityEnabled: boolean;
  telemetryAirQualityInterval: number;
  telemetryPowerMeasurementEnabled: boolean;
  telemetryPowerUpdateInterval: number;
  telemetryPowerScreenEnabled: boolean;
  telemetryHealthMeasurementEnabled: boolean;
  telemetryHealthUpdateInterval: number;
  telemetryHealthScreenEnabled: boolean;
  onTelemetryConfigChange: (field: string, value: any) => void;
  onSaveTelemetryConfig: () => Promise<void>;

  // Status Message Config
  statusMessageNodeStatus: string;
  onStatusMessageConfigChange: (field: string, value: any) => void;
  onSaveStatusMessageConfig: () => Promise<void>;
  statusMessageIsDisabled: boolean;

  // Traffic Management Config (v2.7.22 schema)
  // Traffic Management — v2.8 "non-zero implies enabled" schema (#5123).
  trafficManagementPositionMinIntervalSecs: number;
  trafficManagementNodeinfoDirectResponseMaxHops: number;
  trafficManagementRateLimitWindowSecs: number;
  trafficManagementRateLimitMaxPackets: number;
  trafficManagementUnknownPacketThreshold: number;
  onTrafficManagementConfigChange: (field: string, value: any) => void;
  onSaveTrafficManagementConfig: () => Promise<void>;
  trafficManagementIsDisabled: boolean;

  // MeshBeacon Config (firmware 2.8+, #3854)
  meshBeaconListenEnabled: boolean;
  meshBeaconBroadcastEnabled: boolean;
  meshBeaconLegacySplit: boolean;
  meshBeaconBroadcastMessage: string;
  meshBeaconBroadcastOfferChannelName: string;
  meshBeaconBroadcastOfferChannelPsk: string;
  meshBeaconBroadcastOfferChannelUseAead: boolean;
  meshBeaconBroadcastOfferRegion: number;
  meshBeaconBroadcastOfferPreset: number | null;
  meshBeaconBroadcastOfferFrequencySlot: number | null;
  // Interval + broadcast targets (issue #4802). The single `broadcast_on_*`
  // transmit fields were removed from the firmware and their tags reserved
  // (issue #5062) — the targets list is now the only transmit destination.
  meshBeaconBroadcastIntervalSecs: number;
  meshBeaconBroadcastTargets: BroadcastTarget[];
  /** The remote node's channel table, for the per-target channel slot picker. */
  meshBeaconChannels?: Channel[];
  // Narrower than the sibling module handlers' `value: any` — every scalar
  // MeshBeacon field is one of these, and `null` is meaningful (offer-no-preset).
  onMeshBeaconConfigChange: (field: string, value: string | number | boolean | null) => void;
  // The repeated targets list is an array, so it gets its own setter rather than
  // being squeezed through the scalar onMeshBeaconConfigChange above.
  onMeshBeaconTargetsChange: (targets: BroadcastTarget[]) => void;
  onSaveMeshBeaconConfig: () => Promise<void>;
  meshBeaconIsDisabled: boolean;

  // Common
  isExecuting: boolean;
  selectedNodeNum: number | null;

  // Section header actions (load buttons)
  mqttHeaderActions?: React.ReactNode;
  neighborInfoHeaderActions?: React.ReactNode;
  telemetryHeaderActions?: React.ReactNode;
  statusMessageHeaderActions?: React.ReactNode;
  trafficManagementHeaderActions?: React.ReactNode;
  meshBeaconHeaderActions?: React.ReactNode;
  // TAK team + role (firmware 2.8+, #5613)
  takTeam: number;
  takRole: number;
  onTAKConfigChange: (field: 'team' | 'role', value: number) => void;
  onSaveTAKConfig: () => Promise<void>;
  takIsDisabled: boolean;
  takHeaderActions?: React.ReactNode;
}

export const ModuleConfigurationSection: React.FC<ModuleConfigurationSectionProps> = ({
  CollapsibleSection,
  mqttEnabled,
  mqttAddress,
  mqttUsername,
  mqttPassword,
  mqttEncryptionEnabled,
  mqttJsonEnabled,
  mqttRoot,
  mqttTlsEnabled,
  mqttProxyToClientEnabled,
  mqttMapReportingEnabled,
  mqttMapPublishIntervalSecs,
  mqttMapPositionPrecision,
  mqttMapShouldReportLocation,
  mqttLoadedForSelectedNode,
  mqttSavedRoot,
  onMQTTConfigChange,
  onSaveMQTTConfig,
  neighborInfoEnabled,
  neighborInfoUpdateInterval,
  neighborInfoTransmitOverLora,
  onNeighborInfoConfigChange,
  onSaveNeighborInfoConfig,
  telemetryDeviceUpdateInterval,
  telemetryDeviceTelemetryEnabled,
  telemetryEnvironmentUpdateInterval,
  telemetryEnvironmentMeasurementEnabled,
  telemetryEnvironmentScreenEnabled,
  telemetryEnvironmentDisplayFahrenheit,
  telemetryAirQualityEnabled,
  telemetryAirQualityInterval,
  telemetryPowerMeasurementEnabled,
  telemetryPowerUpdateInterval,
  telemetryPowerScreenEnabled,
  telemetryHealthMeasurementEnabled,
  telemetryHealthUpdateInterval,
  telemetryHealthScreenEnabled,
  onTelemetryConfigChange,
  onSaveTelemetryConfig,
  statusMessageNodeStatus,
  onStatusMessageConfigChange,
  onSaveStatusMessageConfig,
  statusMessageIsDisabled,
  trafficManagementPositionMinIntervalSecs,
  trafficManagementNodeinfoDirectResponseMaxHops,
  trafficManagementRateLimitWindowSecs,
  trafficManagementRateLimitMaxPackets,
  trafficManagementUnknownPacketThreshold,
  onTrafficManagementConfigChange,
  onSaveTrafficManagementConfig,
  trafficManagementIsDisabled,
  meshBeaconListenEnabled,
  meshBeaconBroadcastEnabled,
  meshBeaconLegacySplit,
  meshBeaconBroadcastMessage,
  meshBeaconBroadcastOfferChannelName,
  meshBeaconBroadcastOfferChannelPsk,
  meshBeaconBroadcastOfferChannelUseAead,
  meshBeaconBroadcastOfferRegion,
  meshBeaconBroadcastOfferPreset,
  meshBeaconBroadcastOfferFrequencySlot,
  meshBeaconBroadcastIntervalSecs,
  meshBeaconBroadcastTargets,
  meshBeaconChannels,
  onMeshBeaconConfigChange,
  onMeshBeaconTargetsChange,
  onSaveMeshBeaconConfig,
  meshBeaconIsDisabled,
  isExecuting,
  selectedNodeNum,
  mqttHeaderActions,
  neighborInfoHeaderActions,
  telemetryHeaderActions,
  statusMessageHeaderActions,
  trafficManagementHeaderActions,
  meshBeaconHeaderActions,
  takTeam,
  takRole,
  onTAKConfigChange,
  onSaveTAKConfig,
  takIsDisabled,
  takHeaderActions,
}) => {
  const { t } = useTranslation();
  const { sourceId: rootFinderSourceId } = useSource();
  // The server refuses a changed root that breaks the root rules (#6338).
  const mqttRootBlocksSave = isChangedInvalidMqttRoot(mqttRoot, mqttSavedRoot);

  // nanopb caps the message, offer name and offer key. One byte over and the
  // device drops the entire MeshBeacon config with no error and no log line, so
  // the save button is blocked rather than letting the user find out by the
  // settings silently not sticking (#5062).
  const meshBeaconSizes = measureMeshBeacon({
    broadcastMessage: meshBeaconBroadcastMessage,
    broadcastOfferChannelName: meshBeaconBroadcastOfferChannelName,
    broadcastOfferChannelPsk: meshBeaconBroadcastOfferChannelPsk,
  });

  // #5649: one scope per independently-saved group. A blank or out-of-range
  // number field blocks only its own Save, so nothing invalid goes to the node.
  const mqttNumbers = useNumberInputScope();
  const neighborInfoNumbers = useNumberInputScope();
  const telemetryNumbers = useNumberInputScope();
  const trafficManagementNumbers = useNumberInputScope();
  const meshBeaconNumbers = useNumberInputScope();

  return (
    <CollapsibleSection
      id="module-config"
      title={t('admin_commands.module_configuration', 'Module Configuration')}
    >
      {/* MQTT Config Section */}
      <NumberInputScope scope={mqttNumbers}>
      <CollapsibleSection
        id="admin-mqtt-config"
        title={t('admin_commands.mqtt_configuration')}
        nested={true}
        headerActions={mqttHeaderActions}
      >
        <div className="setting-item">
          <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
            <input
              type="checkbox"
              checked={mqttEnabled}
              onChange={(e) => onMQTTConfigChange('enabled', e.target.checked)}
              disabled={isExecuting}
              style={{ width: 'auto', margin: 0, flexShrink: 0 }}
            />
            <div style={{ flex: 1 }}>
              <div>{t('admin_commands.enable_mqtt')}</div>
              <span className="setting-description">{t('admin_commands.enable_mqtt_description')}</span>
            </div>
          </label>
        </div>
        {mqttEnabled && (
          <>
            <BrokerPresetSelector
              id="adminMqttBrokerPreset"
              layout="settings"
              disabled={isExecuting}
              matchPreset={(candidates) => matchDevicePreset({ address: mqttAddress, tlsEnabled: mqttTlsEnabled }, candidates)}
              getDraft={() => devicePresetDraft({
                address: mqttAddress,
                tlsEnabled: mqttTlsEnabled,
                username: mqttUsername,
                password: mqttPassword,
                root: mqttRoot,
              })}
              onApplyPreset={(preset) => {
                // #5689: edits the form only; the remote node hears nothing
                // until the MQTT Save button below.
                const { fields, kept } = applyPresetToDevice(preset, {
                  address: mqttAddress,
                  username: mqttUsername,
                  password: mqttPassword,
                  tlsEnabled: mqttTlsEnabled,
                });
                onMQTTConfigChange('address', fields.address);
                onMQTTConfigChange('username', fields.username);
                onMQTTConfigChange('password', fields.password);
                onMQTTConfigChange('tlsEnabled', fields.tlsEnabled);
                if (fields.root !== undefined) onMQTTConfigChange('root', fields.root);
                // Remote admin is admin-only, and admins are shown every saved
                // login, so `kept.serverFill` never happens here (#5794).
                return kept;
              }}
            />
            <div className="setting-item">
              <label>
                {t('admin_commands.server_address')}
                <span className="setting-description">{t('admin_commands.server_address_description')}</span>
              </label>
              <input
                type="text"
                value={mqttAddress}
                onChange={(e) => onMQTTConfigChange('address', e.target.value)}
                disabled={isExecuting}
                placeholder="mqtt.meshtastic.org"
                className="setting-input"
                style={{ width: '100%', maxWidth: '600px' }}
              />
            </div>
            <div className="setting-item">
              <label>
                Username
                <span className="setting-description">MQTT broker username</span>
              </label>
              <input
                type="text"
                value={mqttUsername}
                onChange={(e) => onMQTTConfigChange('username', e.target.value)}
                disabled={isExecuting}
                className="setting-input"
                style={{ width: '100%', maxWidth: '600px' }}
              />
            </div>
            <div className="setting-item">
              <label>
                Password
                <span className="setting-description">MQTT broker password</span>
              </label>
              <PasswordField
                value={mqttPassword}
                onChange={(e) => onMQTTConfigChange('password', e.target.value)}
                disabled={isExecuting}
                className="setting-input"
                style={{ width: '100%', maxWidth: '600px' }}
              />
            </div>
            <div className="setting-item">
              <label>
                Root Topic
                <span className="setting-description">MQTT root topic prefix (e.g., msh/US)</span>
              </label>
              <input
                type="text"
                value={mqttRoot}
                onChange={(e) => onMQTTConfigChange('root', e.target.value)}
                disabled={isExecuting}
                placeholder="msh/US"
                className="setting-input"
                style={{ width: '100%', maxWidth: '600px' }}
              />
              <MqttRootFieldError value={mqttRoot} />
              <MqttRootFinder
                context="remote_device"
                sourceId={rootFinderSourceId}
                nodeNum={selectedNodeNum}
                disabled={isExecuting}
                currentRoot={mqttRoot}
                defaultRegionRoot={defaultDeviceRegionRoot(mqttRoot)}
                getTarget={() => ({
                  broker: { address: mqttAddress, tlsEnabled: mqttTlsEnabled },
                  username: mqttUsername,
                  password: mqttPassword,
                })}
                onPickRoot={(root) => onMQTTConfigChange('root', root)}
              />
            </div>
            <div className="setting-item">
              <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                <input
                  type="checkbox"
                  checked={mqttEncryptionEnabled}
                  onChange={(e) => onMQTTConfigChange('encryptionEnabled', e.target.checked)}
                  disabled={isExecuting}
                  style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                />
                <div style={{ flex: 1 }}>
                  <div>{t('mqtt_config.encryption_enabled', 'Encryption Enabled')}</div>
                  <span className="setting-description">{t('mqtt_config.encryption_description', 'Send encrypted packets to MQTT')}</span>
                </div>
              </label>
            </div>
            <div className="setting-item">
              <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                <input
                  type="checkbox"
                  checked={mqttTlsEnabled}
                  onChange={(e) => onMQTTConfigChange('tlsEnabled', e.target.checked)}
                  disabled={isExecuting}
                  style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                />
                <div style={{ flex: 1 }}>
                  <div>{t('mqtt_config.tls_enabled', 'TLS Enabled')}</div>
                  <span className="setting-description">{t('mqtt_config.tls_description', 'Enable TLS/SSL encryption for MQTT connection')}</span>
                </div>
              </label>
            </div>
            <div className="setting-item">
              <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                <input
                  type="checkbox"
                  checked={mqttJsonEnabled}
                  onChange={(e) => onMQTTConfigChange('jsonEnabled', e.target.checked)}
                  disabled={isExecuting}
                  style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                />
                <div style={{ flex: 1 }}>
                  <div>{t('admin_commands.json_enabled')}</div>
                  <span className="setting-description">{t('admin_commands.json_enabled_description')}</span>
                </div>
              </label>
            </div>
            <div className="setting-item">
              <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                <input
                  type="checkbox"
                  data-testid="admin-mqtt-proxy-to-client"
                  checked={mqttProxyToClientEnabled}
                  onChange={(e) => onMQTTConfigChange('proxyToClientEnabled', e.target.checked)}
                  disabled={isExecuting}
                  style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                />
                <div style={{ flex: 1 }}>
                  <div>{t('mqtt_config.proxy_to_client')}</div>
                  <span className="setting-description">{t('mqtt_config.proxy_to_client_description')}</span>
                </div>
              </label>
            </div>
            <div className="setting-item">
              <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                <input
                  type="checkbox"
                  data-testid="admin-mqtt-map-reporting"
                  checked={mqttMapReportingEnabled}
                  onChange={(e) => onMQTTConfigChange('mapReportingEnabled', e.target.checked)}
                  disabled={isExecuting}
                  style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                />
                <div style={{ flex: 1 }}>
                  <div>{t('mqtt_config.map_reporting')}</div>
                  <span className="setting-description">{t('mqtt_config.map_reporting_description')}</span>
                </div>
              </label>
            </div>
            {mqttMapReportingEnabled && (
              <div style={{
                marginLeft: '1rem',
                paddingLeft: '1rem',
                borderLeft: '2px solid var(--color-surface-active)',
                marginTop: '0.5rem',
                marginBottom: '1rem'
              }}>
                <div className="setting-item">
                  <label htmlFor="adminMqttMapPublishIntervalSecs">
                    {t('mqtt_config.map_publish_interval')}
                    <span className="setting-description">{t('mqtt_config.map_publish_interval_description')}</span>
                  </label>
                  <NumberInput
                    id="adminMqttMapPublishIntervalSecs"
                    min={0}
                    max={4294967295}
                    integer
                    value={mqttMapPublishIntervalSecs}
                    onChange={(v) => onMQTTConfigChange('mapPublishIntervalSecs', v)}
                    disabled={isExecuting}
                    className="setting-input"
                    style={{ width: '150px' }}
                  />
                </div>
                <div className="setting-item">
                  <label htmlFor="adminMqttMapPositionPrecision">
                    {t('mqtt_config.map_position_precision')}
                    <span className="setting-description">{t('mqtt_config.map_position_precision_description')}</span>
                  </label>
                  <NumberInput
                    id="adminMqttMapPositionPrecision"
                    min={10}
                    max={19}
                    alsoValid={[0]}
                    zeroHint={t('zero_hint.map_position_precision')}
                    integer
                    value={mqttMapPositionPrecision}
                    onChange={(v) => onMQTTConfigChange('mapPositionPrecision', v)}
                    disabled={isExecuting}
                    className="setting-input"
                    style={{ width: '100px' }}
                  />
                </div>
                <div className="setting-item">
                  <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                    <input
                      type="checkbox"
                      data-testid="admin-mqtt-map-report-location"
                      checked={mqttMapShouldReportLocation}
                      onChange={(e) => onMQTTConfigChange('mapShouldReportLocation', e.target.checked)}
                      disabled={isExecuting}
                      style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                    />
                    <div style={{ flex: 1 }}>
                      <div>{t('mqtt_config.map_report_location')}</div>
                      <span className="setting-description">{t('mqtt_config.map_report_location_description')}</span>
                    </div>
                  </label>
                </div>
              </div>
            )}
          </>
        )}
        {selectedNodeNum !== null && !mqttLoadedForSelectedNode && (
          <div className="setting-description" style={{ marginBottom: '0.5rem', color: 'var(--color-warning)' }}>
            {t('admin_commands.mqtt_save_needs_load', MQTT_SAVE_NEEDS_LOAD)}
          </div>
        )}
        <button
          className="save-button"
          onClick={mqttNumbers.invalid || mqttRootBlocksSave || !mqttLoadedForSelectedNode ? undefined : onSaveMQTTConfig}
          disabled={isExecuting || selectedNodeNum === null || mqttNumbers.invalid || mqttRootBlocksSave || !mqttLoadedForSelectedNode}
          title={!mqttLoadedForSelectedNode ? t('admin_commands.mqtt_save_needs_load', MQTT_SAVE_NEEDS_LOAD) : undefined}
          style={{
            opacity: (isExecuting || selectedNodeNum === null || mqttNumbers.invalid || mqttRootBlocksSave || !mqttLoadedForSelectedNode) ? 0.5 : 1,
            cursor: (isExecuting || selectedNodeNum === null || mqttNumbers.invalid || mqttRootBlocksSave || !mqttLoadedForSelectedNode) ? 'not-allowed' : 'pointer'
          }}
        >
          {isExecuting ? t('common.saving') : t('admin_commands.save_mqtt_config')}
        </button>
      </CollapsibleSection>
      </NumberInputScope>

      {/* Neighbor Info Config Section */}
      <NumberInputScope scope={neighborInfoNumbers}>
      <CollapsibleSection
        id="admin-neighborinfo-config"
        title={t('admin_commands.neighborinfo_configuration', 'Neighbor Info Configuration')}
        nested={true}
        headerActions={neighborInfoHeaderActions}
      >
        <div className="setting-item">
          <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
            <input
              type="checkbox"
              checked={neighborInfoEnabled}
              onChange={(e) => onNeighborInfoConfigChange('enabled', e.target.checked)}
              disabled={isExecuting}
              style={{ width: 'auto', margin: 0, flexShrink: 0 }}
            />
            <div style={{ flex: 1 }}>
              <div>{t('admin_commands.enable_neighbor_info', 'Enable Neighbor Info')}</div>
              <span className="setting-description">{t('admin_commands.enable_neighbor_info_description', 'Whether the Neighbor Info module is enabled')}</span>
            </div>
          </label>
        </div>
        {neighborInfoEnabled && (
          <>
            <div className="setting-item">
              <label>
                {t('admin_commands.neighbor_info_update_interval', 'Update Interval (seconds)')}
                <span className="setting-description">{t('admin_commands.neighbor_info_update_interval_description', 'Interval in seconds of how often we should try to send our Neighbor Info (minimum is 14400, i.e., 4 hours)')}</span>
              </label>
              <NumberInput
                integer
                min={14400}
                alsoValid={[0]}
                zeroHint={t('zero_hint.neighbor_info_interval')}
                value={neighborInfoUpdateInterval}
                onChange={(v) => onNeighborInfoConfigChange('updateInterval', v)}
                disabled={isExecuting}
                className="setting-input"
                style={{ width: '100%', maxWidth: '600px' }}
                placeholder="14400"
              />
            </div>
            <div className="setting-item">
              <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                <input
                  type="checkbox"
                  checked={neighborInfoTransmitOverLora}
                  onChange={(e) => onNeighborInfoConfigChange('transmitOverLora', e.target.checked)}
                  disabled={isExecuting}
                  style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                />
                <div style={{ flex: 1 }}>
                  <div>{t('admin_commands.neighbor_info_transmit_over_lora', 'Transmit Over LoRa')}</div>
                  <span className="setting-description">{t('admin_commands.neighbor_info_transmit_over_lora_description', 'Whether in addition to sending it to MQTT and the PhoneAPI, our NeighborInfo should be transmitted over LoRa. Note that this is not available on a channel with default key and name.')}</span>
                </div>
              </label>
            </div>
          </>
        )}
        <button
          className="save-button"
          onClick={neighborInfoNumbers.invalid ? undefined : onSaveNeighborInfoConfig}
          disabled={isExecuting || selectedNodeNum === null || neighborInfoNumbers.invalid}
          style={{
            opacity: (isExecuting || selectedNodeNum === null || neighborInfoNumbers.invalid) ? 0.5 : 1,
            cursor: (isExecuting || selectedNodeNum === null || neighborInfoNumbers.invalid) ? 'not-allowed' : 'pointer'
          }}
        >
          {isExecuting ? t('common.saving') : t('admin_commands.save_neighbor_info_config', 'Save Neighbor Info Config')}
        </button>
      </CollapsibleSection>
      </NumberInputScope>

      {/* Telemetry Config Section */}
      <NumberInputScope scope={telemetryNumbers}>
      <CollapsibleSection
        id="admin-telemetry-config"
        title={t('admin_commands.telemetry_configuration', 'Telemetry Configuration')}
        nested={true}
        headerActions={telemetryHeaderActions}
      >
        {/* Device Telemetry */}
        <h4 style={{ margin: '0.5rem 0 0.75rem', color: 'var(--color-text-subtle)' }}>
          {t('telemetry_config.device_section', 'Device Telemetry')}
        </h4>
        <div className="setting-item">
          <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
            <input
              type="checkbox"
              checked={telemetryDeviceTelemetryEnabled}
              onChange={(e) => onTelemetryConfigChange('deviceTelemetryEnabled', e.target.checked)}
              disabled={isExecuting}
              style={{ width: 'auto', margin: 0, flexShrink: 0 }}
            />
            <div style={{ flex: 1 }}>
              <div>{t('telemetry_config.device_enabled', 'Device Telemetry Enabled')}</div>
              <span className="setting-description">{t('telemetry_config.device_enabled_description', 'Enable sending device metrics (battery, voltage, etc.) to the mesh network')}</span>
            </div>
          </label>
        </div>
        {telemetryDeviceTelemetryEnabled && (
          <div className="setting-item">
            <label>
              {t('telemetry_config.device_interval', 'Device Update Interval (seconds)')}
              <span className="setting-description">{t('telemetry_config.device_interval_description', 'How often to collect and transmit device metrics (battery, voltage, etc.)')}</span>
            </label>
            <NumberInput
              integer
              min={0}
              value={telemetryDeviceUpdateInterval}
              onChange={(v) => onTelemetryConfigChange('deviceUpdateInterval', v)}
              disabled={isExecuting}
              className="setting-input"
              style={{ width: '100%', maxWidth: '600px' }}
              placeholder="900"
            />
          </div>
        )}

        {/* Environment Telemetry */}
        <h4 style={{ margin: '1rem 0 0.75rem', color: 'var(--color-text-subtle)' }}>
          {t('telemetry_config.environment_section', 'Environment Telemetry')}
        </h4>
        <div className="setting-item">
          <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
            <input
              type="checkbox"
              checked={telemetryEnvironmentMeasurementEnabled}
              onChange={(e) => onTelemetryConfigChange('environmentMeasurementEnabled', e.target.checked)}
              disabled={isExecuting}
              style={{ width: 'auto', margin: 0, flexShrink: 0 }}
            />
            <div style={{ flex: 1 }}>
              <div>{t('telemetry_config.environment_enabled', 'Environment Measurement Enabled')}</div>
              <span className="setting-description">{t('telemetry_config.environment_enabled_description', 'Enable collection of environment sensor data (temperature, humidity, etc.)')}</span>
            </div>
          </label>
        </div>
        {telemetryEnvironmentMeasurementEnabled && (
          <>
            <div className="setting-item">
              <label>
                {t('telemetry_config.environment_interval', 'Environment Update Interval (seconds)')}
                <span className="setting-description">{t('telemetry_config.environment_interval_description', 'How often to collect and transmit environment metrics')}</span>
              </label>
              <NumberInput
                integer
                min={0}
                value={telemetryEnvironmentUpdateInterval}
                onChange={(v) => onTelemetryConfigChange('environmentUpdateInterval', v)}
                disabled={isExecuting}
                className="setting-input"
                style={{ width: '100%', maxWidth: '600px' }}
                placeholder="900"
              />
            </div>
            <div className="setting-item">
              <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                <input
                  type="checkbox"
                  checked={telemetryEnvironmentScreenEnabled}
                  onChange={(e) => onTelemetryConfigChange('environmentScreenEnabled', e.target.checked)}
                  disabled={isExecuting}
                  style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                />
                <div style={{ flex: 1 }}>
                  <div>{t('telemetry_config.environment_screen', 'Show on Device Screen')}</div>
                  <span className="setting-description">{t('telemetry_config.environment_screen_description', 'Display environment data on the device screen')}</span>
                </div>
              </label>
            </div>
            <div className="setting-item">
              <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                <input
                  type="checkbox"
                  checked={telemetryEnvironmentDisplayFahrenheit}
                  onChange={(e) => onTelemetryConfigChange('environmentDisplayFahrenheit', e.target.checked)}
                  disabled={isExecuting}
                  style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                />
                <div style={{ flex: 1 }}>
                  <div>{t('telemetry_config.environment_fahrenheit', 'Display in Fahrenheit')}</div>
                  <span className="setting-description">{t('telemetry_config.environment_fahrenheit_description', 'Display temperature in Fahrenheit instead of Celsius')}</span>
                </div>
              </label>
            </div>
          </>
        )}

        {/* Advanced Settings (Air Quality & Power) */}
        <CollapsibleSection
          id="admin-telemetry-advanced"
          title={t('telemetry_config.advanced_settings', 'Advanced Settings')}
          nested={true}
        >
          {/* Air Quality */}
          <h4 style={{ margin: '0.5rem 0 0.75rem', color: 'var(--color-text-subtle)' }}>
            {t('telemetry_config.air_quality_section', 'Air Quality Metrics')}
          </h4>
          <div className="setting-item">
            <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
              <input
                type="checkbox"
                checked={telemetryAirQualityEnabled}
                onChange={(e) => onTelemetryConfigChange('airQualityEnabled', e.target.checked)}
                disabled={isExecuting}
                style={{ width: 'auto', margin: 0, flexShrink: 0 }}
              />
              <div style={{ flex: 1 }}>
                <div>{t('telemetry_config.air_quality_enabled', 'Air Quality Enabled')}</div>
                <span className="setting-description">{t('telemetry_config.air_quality_enabled_description', 'Enable air quality sensor collection')}</span>
              </div>
            </label>
          </div>
          {telemetryAirQualityEnabled && (
            <div className="setting-item">
              <label>
                {t('telemetry_config.air_quality_interval', 'Air Quality Interval (seconds)')}
                <span className="setting-description">{t('telemetry_config.air_quality_interval_description', 'How often to collect air quality metrics')}</span>
              </label>
              <NumberInput
                integer
                min={0}
                value={telemetryAirQualityInterval}
                onChange={(v) => onTelemetryConfigChange('airQualityInterval', v)}
                disabled={isExecuting}
                className="setting-input"
                style={{ width: '100%', maxWidth: '600px' }}
                placeholder="900"
              />
            </div>
          )}

          {/* Power Metrics */}
          <h4 style={{ margin: '1rem 0 0.75rem', color: 'var(--color-text-subtle)' }}>
            {t('telemetry_config.power_section', 'Power Metrics')}
          </h4>
          <div className="setting-item">
            <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
              <input
                type="checkbox"
                checked={telemetryPowerMeasurementEnabled}
                onChange={(e) => onTelemetryConfigChange('powerMeasurementEnabled', e.target.checked)}
                disabled={isExecuting}
                style={{ width: 'auto', margin: 0, flexShrink: 0 }}
              />
              <div style={{ flex: 1 }}>
                <div>{t('telemetry_config.power_enabled', 'Power Measurement Enabled')}</div>
                <span className="setting-description">{t('telemetry_config.power_enabled_description', 'Enable power metrics collection (INA sensors)')}</span>
              </div>
            </label>
          </div>
          {telemetryPowerMeasurementEnabled && (
            <>
              <div className="setting-item">
                <label>
                  {t('telemetry_config.power_interval', 'Power Update Interval (seconds)')}
                  <span className="setting-description">{t('telemetry_config.power_interval_description', 'How often to collect power metrics')}</span>
                </label>
                <NumberInput
                  integer
                  min={0}
                  value={telemetryPowerUpdateInterval}
                  onChange={(v) => onTelemetryConfigChange('powerUpdateInterval', v)}
                  disabled={isExecuting}
                  className="setting-input"
                  style={{ width: '100%', maxWidth: '600px' }}
                  placeholder="900"
                />
              </div>
              <div className="setting-item">
                <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                  <input
                    type="checkbox"
                    checked={telemetryPowerScreenEnabled}
                    onChange={(e) => onTelemetryConfigChange('powerScreenEnabled', e.target.checked)}
                    disabled={isExecuting}
                    style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                  />
                  <div style={{ flex: 1 }}>
                    <div>{t('telemetry_config.power_screen', 'Show Power on Screen')}</div>
                    <span className="setting-description">{t('telemetry_config.power_screen_description', 'Display power metrics on the device screen')}</span>
                  </div>
                </label>
              </div>
            </>
          )}

          {/* Health Metrics */}
          <h4 style={{ margin: '1rem 0 0.75rem', color: 'var(--color-text-subtle)' }}>
            {t('telemetry_config.health_section', 'Health Metrics')}
          </h4>
          <div className="setting-item">
            <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
              <input
                type="checkbox"
                checked={telemetryHealthMeasurementEnabled}
                onChange={(e) => onTelemetryConfigChange('healthMeasurementEnabled', e.target.checked)}
                disabled={isExecuting}
                style={{ width: 'auto', margin: 0, flexShrink: 0 }}
              />
              <div style={{ flex: 1 }}>
                <div>{t('telemetry_config.health_enabled', 'Health Measurement Enabled')}</div>
                <span className="setting-description">{t('telemetry_config.health_enabled_description', 'Enable collection of health telemetry data')}</span>
              </div>
            </label>
          </div>
          {telemetryHealthMeasurementEnabled && (
            <>
              <div className="setting-item">
                <label>
                  {t('telemetry_config.health_interval', 'Health Update Interval (seconds)')}
                  <span className="setting-description">{t('telemetry_config.health_interval_description', 'How often to send health metrics to the mesh')}</span>
                </label>
                <NumberInput
                  integer
                  min={0}
                  value={telemetryHealthUpdateInterval}
                  onChange={(v) => onTelemetryConfigChange('healthUpdateInterval', v)}
                  disabled={isExecuting}
                  className="setting-input"
                  style={{ width: '100%', maxWidth: '600px' }}
                  placeholder="900"
                />
              </div>
              <div className="setting-item">
                <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                  <input
                    type="checkbox"
                    checked={telemetryHealthScreenEnabled}
                    onChange={(e) => onTelemetryConfigChange('healthScreenEnabled', e.target.checked)}
                    disabled={isExecuting}
                    style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                  />
                  <div style={{ flex: 1 }}>
                    <div>{t('telemetry_config.health_screen', 'Health Screen Enabled')}</div>
                    <span className="setting-description">{t('telemetry_config.health_screen_description', 'Display health metrics on the device screen')}</span>
                  </div>
                </label>
              </div>
            </>
          )}
        </CollapsibleSection>

        <button
          className="save-button"
          onClick={telemetryNumbers.invalid ? undefined : onSaveTelemetryConfig}
          disabled={isExecuting || selectedNodeNum === null || telemetryNumbers.invalid}
          style={{
            marginTop: '1rem',
            opacity: (isExecuting || selectedNodeNum === null || telemetryNumbers.invalid) ? 0.5 : 1,
            cursor: (isExecuting || selectedNodeNum === null || telemetryNumbers.invalid) ? 'not-allowed' : 'pointer'
          }}
        >
          {isExecuting ? t('common.saving') : t('telemetry_config.save_button', 'Save Telemetry Config')}
        </button>
      </CollapsibleSection>
      </NumberInputScope>

      {/* Status Message Config Section */}
      <CollapsibleSection
        id="admin-statusmessage-config"
        title={t('statusmessage_config.title', 'Status Message')}
        nested={true}
        headerActions={statusMessageHeaderActions}
      >
        {statusMessageIsDisabled && (
          <div style={{
            padding: '1rem',
            backgroundColor: 'var(--color-surface)',
            borderRadius: '0.5rem',
            color: 'var(--color-text-subtle)',
            fontStyle: 'italic',
            marginBottom: '1rem'
          }}>
            {t('statusmessage_config.unsupported', 'Unsupported by device firmware — Requires firmware 2.7.20 or greater')}
          </div>
        )}
        <div style={statusMessageIsDisabled ? { opacity: 0.4, pointerEvents: 'none' } : undefined}>
          <div className="setting-item">
            <label>
              {t('statusmessage_config.node_status', 'Node Status')}
              <span className="setting-description">
                {t(
                  'statusmessage_config.node_status_description_bytes',
                  'A short status message shown for this node. Up to {{max}} bytes: an emoji takes 4 or more.',
                  { max: NODE_STATUS_MAX_BYTES },
                )}
              </span>
            </label>
            <div className={statusMessageStyles.field}>
              <input
                type="text"
                value={statusMessageNodeStatus}
                // Byte limit, not a character count (#5616): see NODE_STATUS_MAX_BYTES.
                onChange={(e) => onStatusMessageConfigChange('nodeStatus', truncateToUtf8Bytes(e.target.value))}
                disabled={isExecuting || statusMessageIsDisabled}
                className={`setting-input ${statusMessageStyles.input}`}
                placeholder={t('statusmessage_config.node_status_placeholder', 'Enter status message...')}
              />
              <span className={utf8ByteLength(statusMessageNodeStatus) >= NODE_STATUS_MAX_BYTES - 10 ? `${statusMessageStyles.counter} ${statusMessageStyles.counterNearLimit}` : statusMessageStyles.counter}>
                {t('statusmessage_config.byte_counter', '{{used}}/{{max}} bytes', { used: utf8ByteLength(statusMessageNodeStatus), max: NODE_STATUS_MAX_BYTES })}
              </span>
            </div>
          </div>
          <button
            className="save-button"
            onClick={onSaveStatusMessageConfig}
            disabled={isExecuting || selectedNodeNum === null || statusMessageIsDisabled}
            style={{
              marginTop: '1.5rem',
              opacity: (isExecuting || selectedNodeNum === null || statusMessageIsDisabled) ? 0.5 : 1,
              cursor: (isExecuting || selectedNodeNum === null || statusMessageIsDisabled) ? 'not-allowed' : 'pointer'
            }}
          >
            {isExecuting ? t('common.saving') : t('statusmessage_config.save_button', 'Save Status Message Config')}
          </button>
        </div>
      </CollapsibleSection>

      {/* Traffic Management Config Section */}
      <NumberInputScope scope={trafficManagementNumbers}>
      <CollapsibleSection
        id="admin-trafficmanagement-config"
        title={t('trafficmanagement_config.title', 'Traffic Management')}
        nested={true}
        headerActions={trafficManagementHeaderActions}
      >
        {trafficManagementIsDisabled && (
          <div style={{
            padding: '1rem',
            backgroundColor: 'var(--color-surface)',
            borderRadius: '0.5rem',
            color: 'var(--color-text-subtle)',
            fontStyle: 'italic',
            marginBottom: '1rem'
          }}>
            {t('trafficmanagement_config.unsupported', 'Unsupported by this device — Traffic Management requires Meshtastic firmware 2.8.0 or newer. Saving on 2.7.x firmware would not persist on the device.')}
          </div>
        )}
        <div style={trafficManagementIsDisabled ? { opacity: 0.4, pointerEvents: 'none' } : undefined}>
          {/* v2.8 schema: the bool toggles and position_precision_bits were removed
              upstream and their tags reserved. Every knob below is a uint32 where a
              non-zero value implicitly enables the feature and 0 turns it off, which
              is exactly how TrafficManagementModule.cpp reads them (#5123). */}
          <p className="setting-description" style={{ marginBottom: '1rem' }}>
            {t('trafficmanagement_config.zero_disables', 'Packet inspection and traffic shaping to reduce channel utilization. Each setting below is enabled by giving it a non-zero value; leave it at 0 to turn that feature off.')}
          </p>

          {/* Position Dedup */}
          <div style={{ marginLeft: '1rem', paddingLeft: '1rem', borderLeft: '2px solid var(--color-surface-hover)', marginBottom: '0.5rem' }}>
            <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', marginBottom: '0.5rem' }}>{t('trafficmanagement_config.position_dedup', 'Position Deduplication')}</div>
            <div className="setting-item">
              <label>{t('trafficmanagement_config.position_min_interval_secs', 'Min Interval (seconds)')}</label>
              <NumberInput integer min={0} value={trafficManagementPositionMinIntervalSecs} onChange={(v) => onTrafficManagementConfigChange('positionMinIntervalSecs', v)} disabled={isExecuting || trafficManagementIsDisabled} className="setting-input" />
              <span className="setting-description">{t('trafficmanagement_config.position_min_interval_secs_desc_v28', 'Minimum seconds between position updates per node. 0 disables position deduplication. Precision comes from the channel\'s own Position Precision setting.')}</span>
            </div>
          </div>

          {/* NodeInfo Direct Response */}
          <div style={{ marginLeft: '1rem', paddingLeft: '1rem', borderLeft: '2px solid var(--color-surface-hover)', marginBottom: '0.5rem' }}>
            <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', marginBottom: '0.5rem' }}>{t('trafficmanagement_config.nodeinfo_direct_response', 'NodeInfo Direct Response')}</div>
            <div className="setting-item">
              <label>{t('trafficmanagement_config.nodeinfo_max_hops', 'Max Hops')}</label>
              <NumberInput integer min={0} max={7} value={trafficManagementNodeinfoDirectResponseMaxHops} onChange={(v) => onTrafficManagementConfigChange('nodeinfoDirectResponseMaxHops', v)} disabled={isExecuting || trafficManagementIsDisabled} className="setting-input" />
              <span className="setting-description">{t('trafficmanagement_config.nodeinfo_max_hops_desc_v28', 'Max hop distance from the requestor at which NodeInfo is answered from cache. 0 disables direct response.')}</span>
            </div>
          </div>

          {/* Rate Limiting */}
          <div style={{ marginLeft: '1rem', paddingLeft: '1rem', borderLeft: '2px solid var(--color-surface-hover)', marginBottom: '0.5rem' }}>
            <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', marginBottom: '0.5rem' }}>{t('trafficmanagement_config.rate_limiting', 'Rate Limiting')}</div>
            <div className="setting-item">
              <label>{t('trafficmanagement_config.rate_limit_window', 'Window (seconds)')}</label>
              <NumberInput integer min={0} value={trafficManagementRateLimitWindowSecs} onChange={(v) => onTrafficManagementConfigChange('rateLimitWindowSecs', v)} disabled={isExecuting || trafficManagementIsDisabled} className="setting-input" />
              <span className="setting-description">{t('trafficmanagement_config.rate_limit_pair_desc', 'Rate limiting runs only when both Window and Max Packets are non-zero.')}</span>
            </div>
            <div className="setting-item">
              <label>{t('trafficmanagement_config.rate_limit_max_packets', 'Max Packets Per Window')}</label>
              <NumberInput integer min={0} value={trafficManagementRateLimitMaxPackets} onChange={(v) => onTrafficManagementConfigChange('rateLimitMaxPackets', v)} disabled={isExecuting || trafficManagementIsDisabled} className="setting-input" />
            </div>
          </div>

          {/* Drop Unknown */}
          <div style={{ marginLeft: '1rem', paddingLeft: '1rem', borderLeft: '2px solid var(--color-surface-hover)', marginBottom: '0.5rem' }}>
            <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', marginBottom: '0.5rem' }}>{t('trafficmanagement_config.drop_unknown', 'Drop Unknown Packets')}</div>
            <div className="setting-item">
              <label>{t('trafficmanagement_config.unknown_packet_threshold', 'Unknown Packet Threshold')}</label>
              <NumberInput integer min={0} value={trafficManagementUnknownPacketThreshold} onChange={(v) => onTrafficManagementConfigChange('unknownPacketThreshold', v)} disabled={isExecuting || trafficManagementIsDisabled} className="setting-input" />
              <span className="setting-description">{t('trafficmanagement_config.unknown_packet_threshold_desc_v28', 'Unknown/undecryptable packets from a node within the rate window before it is dropped. 0 disables unknown-packet filtering.')}</span>
            </div>
          </div>

          <button
            className="save-button"
            onClick={trafficManagementNumbers.invalid ? undefined : onSaveTrafficManagementConfig}
            disabled={isExecuting || selectedNodeNum === null || trafficManagementIsDisabled || trafficManagementNumbers.invalid}
            style={{
              marginTop: '1rem',
              opacity: (isExecuting || selectedNodeNum === null || trafficManagementIsDisabled || trafficManagementNumbers.invalid) ? 0.5 : 1,
              cursor: (isExecuting || selectedNodeNum === null || trafficManagementIsDisabled || trafficManagementNumbers.invalid) ? 'not-allowed' : 'pointer'
            }}
          >
            {isExecuting ? t('common.saving') : t('trafficmanagement_config.save_button', 'Save Traffic Management Config')}
          </button>
        </div>
      </CollapsibleSection>
      </NumberInputScope>

      {/* TAK Config Section (firmware 2.8+, #5613) */}
      <CollapsibleSection
        id="admin-tak-config"
        title={t('tak_config.title')}
        nested={true}
        headerActions={takHeaderActions}
      >
        {takIsDisabled && (
          <div className={takStyles.unsupported} data-testid="admin-tak-unsupported">
            {t('tak_config.unsupported')}
          </div>
        )}
        <div className={takIsDisabled ? takStyles.dimmed : undefined}>
          <TAKConfigFields
            team={takTeam}
            role={takRole}
            onChange={onTAKConfigChange}
            disabled={isExecuting || takIsDisabled}
            idPrefix="adminTak"
          />
          <button
            className="save-button"
            data-testid="admin-tak-save"
            onClick={onSaveTAKConfig}
            disabled={isExecuting || selectedNodeNum === null || takIsDisabled}
          >
            {isExecuting ? t('common.saving') : t('tak_config.save_button')}
          </button>
        </div>
      </CollapsibleSection>

      {/* MeshBeacon Config Section (firmware 2.8+, #3854) */}
      <NumberInputScope scope={meshBeaconNumbers}>
      <CollapsibleSection
        id="admin-meshbeacon-config"
        title={t('meshbeacon_config.title', 'MeshBeacon')}
        nested={true}
        headerActions={meshBeaconHeaderActions}
      >
        {meshBeaconIsDisabled && (
          <div style={{
            padding: '1rem',
            backgroundColor: 'var(--color-surface)',
            borderRadius: '0.5rem',
            color: 'var(--color-text-subtle)',
            fontStyle: 'italic',
            marginBottom: '1rem'
          }}>
            {t('meshbeacon_config.unsupported', 'Unsupported by device firmware — requires 2.8 or newer (not yet in any stable release)')}
          </div>
        )}
        <div style={meshBeaconIsDisabled ? { opacity: 0.4, pointerEvents: 'none' } : undefined}>
          <div className="setting-item">
            <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
              <input
                type="checkbox"
                checked={meshBeaconListenEnabled}
                onChange={(e) => onMeshBeaconConfigChange('listenEnabled', e.target.checked)}
                disabled={isExecuting || meshBeaconIsDisabled}
                style={{ width: 'auto', margin: 0, flexShrink: 0 }}
              />
              <div style={{ flex: 1 }}>
                <div>{t('meshbeacon_config.listen_enabled', 'Listen for beacons')}</div>
                <span className="setting-description">{t('meshbeacon_config.listen_enabled_description', 'Receive MESH_BEACON_APP packets from other nodes. The text is delivered to the local inbox; any offered channel or preset is stored for you to act on — firmware never applies it automatically.')}</span>
              </div>
            </label>
          </div>

          <div className="setting-item">
            <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
              <input
                type="checkbox"
                checked={meshBeaconBroadcastEnabled}
                onChange={(e) => onMeshBeaconConfigChange('broadcastEnabled', e.target.checked)}
                disabled={isExecuting || meshBeaconIsDisabled}
                style={{ width: 'auto', margin: 0, flexShrink: 0 }}
              />
              <div style={{ flex: 1 }}>
                <div>{t('meshbeacon_config.broadcast_enabled', 'Broadcast beacons')}</div>
                <span className="setting-description">{t('meshbeacon_config.broadcast_enabled_description', 'Periodically broadcast this node\'s beacon to the mesh.')}</span>
              </div>
            </label>
          </div>

          {/* An over-length field blocks Save, so keep it in view even with broadcast off. */}
          {(meshBeaconBroadcastEnabled || meshBeaconIsDisabled || meshBeaconSizes.tooLong) && (
            <div style={{ marginLeft: '1rem', paddingLeft: '1rem', borderLeft: '2px solid var(--color-surface-hover)', marginBottom: '0.5rem' }}>
              <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', marginBottom: '0.5rem' }}>{t('meshbeacon_config.broadcast_section', 'Broadcast Content')}</div>
              <MeshBeaconNotes />

              <div className="setting-item">
                <label>{t('meshbeacon_config.broadcast_message', 'Beacon Message')}</label>
                <input
                  type="text"
                  value={meshBeaconBroadcastMessage}
                  onChange={(e) => onMeshBeaconConfigChange('broadcastMessage', e.target.value)}
                  disabled={isExecuting || meshBeaconIsDisabled}
                  className="setting-input"
                  placeholder={t('meshbeacon_config.broadcast_message_placeholder', 'e.g. Welcome to the local mesh')}
                />
                <span className="setting-description">
                  {t('meshbeacon_config.broadcast_message_desc', 'Human-readable text sent with each beacon.')}
                  {' '}
                  <MeshBeaconByteHint used={meshBeaconSizes.messageBytes} max={MESH_BEACON_MESSAGE_MAX_BYTES} />
                </span>
              </div>

              <div className="setting-item">
                <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                  <input
                    type="checkbox"
                    checked={meshBeaconLegacySplit}
                    onChange={(e) => onMeshBeaconConfigChange('legacySplit', e.target.checked)}
                    disabled={isExecuting || meshBeaconIsDisabled}
                    style={{ width: 'auto', margin: 0, flexShrink: 0 }}
                  />
                  <div style={{ flex: 1 }}>
                    <div>{t('meshbeacon_config.legacy_split', 'Legacy split')}</div>
                    <span className="setting-description">{t('meshbeacon_config.legacy_split_desc', 'Send the text and the offer as two packets, so nodes that only decode text messages still see the text. Costs one extra transmission per beacon.')}</span>
                  </div>
                </label>
              </div>

              <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', margin: '0.75rem 0 0.5rem' }}>{t('meshbeacon_config.offer_section', 'Offered Network (optional)')}</div>

              <div className="setting-item">
                <label>{t('meshbeacon_config.offer_channel_name', 'Offer Channel Name')}</label>
                <input
                  type="text"
                  value={meshBeaconBroadcastOfferChannelName}
                  onChange={(e) => onMeshBeaconConfigChange('broadcastOfferChannelName', e.target.value)}
                  disabled={isExecuting || meshBeaconIsDisabled}
                  className="setting-input"
                />
                <span className="setting-description">{t('meshbeacon_config.offer_channel_name_desc', 'Channel advertised to listeners. Leave blank to advertise no channel.')}{' '}<MeshBeaconByteHint used={meshBeaconSizes.nameBytes} max={MESH_BEACON_OFFER_NAME_MAX_BYTES} /></span>
              </div>

              {meshBeaconBroadcastOfferChannelName.trim().length > 0 && (
                <>
                  <div className="setting-item">
                    <label>{t('meshbeacon_config.offer_channel_psk', 'Offer Channel PSK')}</label>
                    <input
                      type="text"
                      value={meshBeaconBroadcastOfferChannelPsk}
                      onChange={(e) => onMeshBeaconConfigChange('broadcastOfferChannelPsk', e.target.value)}
                      disabled={isExecuting || meshBeaconIsDisabled}
                      className="setting-input"
                      placeholder={t('meshbeacon_config.offer_channel_psk_placeholder', 'base64, e.g. AQ==')}
                    />
                    <span className="setting-description">{t('meshbeacon_config.offer_channel_psk_desc', 'Base64 pre-shared key for the advertised channel. Anyone receiving the beacon can read this key.')}{' '}<MeshBeaconByteHint used={meshBeaconSizes.pskBytes} max={MESH_BEACON_OFFER_PSK_MAX_BYTES} /></span>
                  </div>
                  <div className="setting-item">
                    <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                      <input
                        data-testid="remote-beacon-offer-aead"
                        type="checkbox"
                        checked={meshBeaconBroadcastOfferChannelUseAead}
                        onChange={(e) => onMeshBeaconConfigChange('broadcastOfferChannelUseAead', e.target.checked)}
                        disabled={isExecuting || meshBeaconIsDisabled}
                        style={{ marginTop: '0.2rem', flexShrink: 0 }}
                      />
                      <div style={{ flex: 1 }}>
                        <div>{t('meshbeacon_config.offer_channel_aead', 'Offered channel uses AEAD')}</div>
                        <span className="setting-description">{t('meshbeacon_config.offer_channel_aead_desc', 'Tells listeners the channel uses AES-CCM. Turn it on only if the channel itself uses AEAD. Joining needs firmware 2.8.1 or later, and older nodes cannot read the channel.')}</span>
                      </div>
                    </label>
                  </div>
                </>
              )}

              <div className="setting-item">
                <label>{t('meshbeacon_config.offer_region', 'Offer Region')}</label>
                <select
                  value={meshBeaconBroadcastOfferRegion}
                  onChange={(e) => onMeshBeaconConfigChange('broadcastOfferRegion', parseInt(e.target.value) || 0)}
                  disabled={isExecuting || meshBeaconIsDisabled}
                  className="setting-input"
                >
                  {REGION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <span className="setting-description">{t('meshbeacon_config.offer_region_desc', 'Region advertised alongside the preset.')}</span>
              </div>

              <div className="setting-item">
                <label>{t('meshbeacon_config.offer_preset', 'Offer Modem Preset')}</label>
                <select
                  value={meshBeaconBroadcastOfferPreset === null ? '' : meshBeaconBroadcastOfferPreset}
                  onChange={(e) => onMeshBeaconConfigChange(
                    'broadcastOfferPreset',
                    e.target.value === '' ? null : parseInt(e.target.value)
                  )}
                  disabled={isExecuting || meshBeaconIsDisabled}
                  className="setting-input"
                >
                  {/* Distinct from LONG_FAST (0): the proto field is optional, so
                      "none" and "LONG_FAST" say different things to listeners. */}
                  <option value="">{t('meshbeacon_config.offer_preset_none', 'None — advertise no preset')}</option>
                  {MODEM_PRESET_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.name} — {option.description}</option>
                  ))}
                </select>
                <span className="setting-description">{t('meshbeacon_config.offer_preset_desc', 'Modem preset advertised with the region — tells listeners "there is a mesh on this preset".')}</span>
              </div>

              <div className="setting-item">
                <label htmlFor="adminMeshBeaconOfferFrequencySlot">{t('meshbeacon_config.offer_frequency_slot', 'Offer Frequency Slot')}</label>
                <NumberInput
                  id="adminMeshBeaconOfferFrequencySlot"
                  allowEmpty
                  integer
                  min={1}
                  value={meshBeaconBroadcastOfferFrequencySlot}
                  onChange={(v) => onMeshBeaconConfigChange('broadcastOfferFrequencySlot', v)}
                  disabled={isExecuting || meshBeaconIsDisabled}
                  className="setting-input"
                  placeholder={t('meshbeacon_config.frequency_slot_auto', 'Automatic')}
                />
                <span className="setting-description">{t('meshbeacon_config.frequency_slot_desc', 'Frequency slot, counting from 1. Leave blank to let nodes work it out from the region, channel name and preset. The radio ignores a slot that does not fit the region and preset. Needs firmware 2.8.2 or newer.')}</span>
              </div>

              <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', margin: '0.75rem 0 0.5rem' }}>{t('meshbeacon_config.transmit_section', 'Transmit Settings')}</div>

              <div className="setting-item">
                <label>{t('meshbeacon_config.interval', 'Broadcast Interval (seconds)')}</label>
                <NumberInput
                  integer
                  min={MESH_BEACON_MIN_INTERVAL_SECS}
                  value={meshBeaconBroadcastIntervalSecs}
                  onChange={(v) => onMeshBeaconConfigChange('broadcastIntervalSecs', v)}
                  disabled={isExecuting || meshBeaconIsDisabled}
                  className="setting-input"
                />
                <span className="setting-description">{t('meshbeacon_config.interval_desc', 'How often to broadcast. Firmware enforces a minimum of 3600 seconds (1 hour) and rejects lower values, so a shorter interval will not persist on the device.')}</span>
              </div>

              <BroadcastTargetsEditor
                targets={meshBeaconBroadcastTargets}
                onChange={onMeshBeaconTargetsChange}
                disabled={isExecuting || meshBeaconIsDisabled}
                channels={meshBeaconChannels}
              />
            </div>
          )}

          <button
            className="save-button"
            onClick={meshBeaconNumbers.invalid ? undefined : onSaveMeshBeaconConfig}
            disabled={isExecuting || selectedNodeNum === null || meshBeaconIsDisabled || meshBeaconSizes.tooLong || meshBeaconNumbers.invalid}
            style={{
              marginTop: '1rem',
              opacity: (isExecuting || selectedNodeNum === null || meshBeaconIsDisabled || meshBeaconSizes.tooLong || meshBeaconNumbers.invalid) ? 0.5 : 1,
              cursor: (isExecuting || selectedNodeNum === null || meshBeaconIsDisabled || meshBeaconSizes.tooLong || meshBeaconNumbers.invalid) ? 'not-allowed' : 'pointer'
            }}
          >
            {isExecuting ? t('common.saving') : t('meshbeacon_config.save_button', 'Save MeshBeacon Config')}
          </button>
        </div>
      </CollapsibleSection>
      </NumberInputScope>
    </CollapsibleSection>
  );
};

